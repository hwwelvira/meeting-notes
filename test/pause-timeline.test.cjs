const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const testPaths = require('./temp-root.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { AudioStore } = require('../app/audio-store.cjs');
const { DiskAsr } = require('../app/asr-recovery.cjs');
const { f32ToPcm16 } = require('../app/asr.cjs');

test('real Capture restart excludes long pauses and reopening latency from disk and ASR queue', async () => {
  const { CaptureTimeline } = await import('../app/audio/capture-timeline.mjs');
  let now = 0;
  class Context {
    constructor() { this.sampleRate = 16000; this.state = 'running'; this.audioWorklet = { addModule: async () => {} }; }
    createMediaStreamSource() { return { connect() {} }; }
    createGain() { return { gain: {}, connect() {} }; }
    async resume() {}
    async close() { this.state = 'closed'; }
  }
  class Node {
    constructor() { this.port = { close() {}, postMessage: () => this.port.onmessage({ data: { flushed: true } }) }; }
    connect() {} disconnect() {}
  }
  const media = async () => { now += 2500; const track = { stop() {} }; return { getAudioTracks: () => [track], getVideoTracks: () => [], getTracks: () => [track] }; };
  const source = await fs.readFile(path.join(__dirname, '../app/audio/capture.js'), 'utf8');
  const Capture = vm.runInNewContext(source.replace('export class Capture', 'class Capture') + '\nCapture', {
    navigator: { mediaDevices: { getUserMedia: media, getDisplayMedia: media } },
    AudioContext: Context, AudioWorkletNode: Node, performance: { now: () => now }, setTimeout, clearTimeout
  });
  const dir = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'pause-timeline-'));
  const store = new AudioStore(dir); let durationMs = 0; const failures = [];
  try {
    for (const pause of [0, 60000, 3600000]) {
      now += pause;
      const timeline = new CaptureTimeline(durationMs);
      const capture = new Capture('microphone', '', timeline, async (buffer, sample) => {
        const pcm = f32ToPcm16(new Float32Array(buffer));
        const offset = await store.append('microphone', pcm, sample);
        durationMs = offset + pcm.length / 32;
      }, e => failures.push(e));
      await capture.start();
      capture.node.port.onmessage({ data: { pcm: new Float32Array(1600).fill(.25).buffer, startSample: 0 } });
      await capture.stop();
    }
    await store.close();
    assert.deepEqual(failures, []);
    assert.equal(durationMs, 300);
    const pcm = await fs.readFile(path.join(dir, 'microphone.pcm'));
    assert.equal(pcm.length, 9600);
    for (let i = 0; i < pcm.length; i += 2) assert.equal(pcm.readInt16LE(i), 8192);
    assert.equal((await fs.stat(path.join(dir, 'microphone.wav'))).size, 9644);
    let sent = 0;
    class Session { constructor() { this.ready = Promise.resolve(); } push(data) { sent += data.length; } async close() { this.finished = true; return true; } }
    const meeting = { state: 'paused' };
    const queue = new DiskAsr({ meeting, dir, source: 'microphone', config: () => ({}), save: async () => {}, sentence: () => {}, status: () => {}, Session, pace: 0 });
    await queue.run(); assert.equal(sent, 9600); assert.equal(queue.progress.pendingMs, 0);
  } finally {
    // Delete only this test's newly-created, resolved temp directory.
    const target = path.resolve(dir), parent = path.resolve(testPaths.tmpdir()) + path.sep;
    assert.ok(target.startsWith(parent) && path.basename(target).startsWith('pause-timeline-'));
    await fs.rm(target, { recursive: true, force: true });
  }
});

test('resumed tracks share one timeline and preserve actual acquisition offsets', async () => {
  const { CaptureTimeline } = await import('../app/audio/capture-timeline.mjs');
  const timeline = new CaptureTimeline(1250.0625);
  assert.equal(timeline.offset(900000), 20001);
  assert.equal(timeline.offset(900025), 20401);
  const next = new CaptureTimeline(1500);
  assert.equal(next.offset(7200000), 24000);
});

test('renderer constructs a fresh shared timeline from saved duration for each capture start', async () => {
  const source = await fs.readFile(path.join(__dirname, '../app/renderer.js'), 'utf8');
  const body = source.slice(source.indexOf('async function captureStart('), source.indexOf('async function stopCapture('));
  const received = [];
  const { CaptureTimeline } = await import('../app/audio/capture-timeline.mjs');
  class Capture { constructor(source, device, timeline) { received.push({ source, timeline }); } async start() {} async stop() {} }
  const start = vm.runInNewContext(body + '\ncaptureStart', { CaptureTimeline, Capture, api: {}, toast() {}, busy: false });
  await start({ durationMs: 100, sources: ['microphone', 'system'] }, '');
  await start({ durationMs: 200, sources: ['microphone', 'system'] }, '');
  assert.equal(received[0].timeline, received[1].timeline);
  assert.notEqual(received[0].timeline, received[2].timeline);
  assert.equal(received[0].timeline.offset(60000), 1600);
  assert.equal(received[2].timeline.offset(120000), 3200);
});
