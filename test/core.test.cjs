const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const testPaths = require('./temp-root.cjs');
const vm = require('node:vm');
const { f32ToPcm16 } = require('../app/asr.cjs');
const { AudioStore } = require('../app/audio-store.cjs');
const { stabilize, assignSpeaker, alignWords } = require('../app/speakers.cjs');
const { MeetingEngine } = require('../app/engine.cjs');
const { randomUUID } = require('node:crypto');
test('PCM conversion saturates and rejects NaN audio', () => { const b = f32ToPcm16(new Float32Array([-2, -1, 0, 1, 2, NaN])); assert.deepEqual([...new Int16Array(b.buffer, b.byteOffset, 6)], [-32768, -32768, 0, 32767, 32767, 0]); });
test('speaker labels survive cluster number permutation and manual corrections', () => {
  const old = [{ startMs: 0, endMs: 1000, speakerId: 'speaker-1' }, { startMs: 1200, endMs: 2400, speakerId: 'speaker-2' }];
  const next = stabilize([{ startMs: 0, endMs: 1000, cluster: 7 }, { startMs: 1200, endMs: 2400, cluster: 2 }], old, 3);
  assert.equal(next.turns[0].speakerId, 'speaker-1'); assert.equal(next.turns[1].speakerId, 'speaker-2');
  assert.equal(assignSpeaker({ startMs: 0, endMs: 2400 }, next.turns), null);
  assert.equal(assignSpeaker({ startMs: 0, endMs: 1000, manualSpeaker: 'speaker-2' }, next.turns), 'speaker-2');
});
test('independent audio files keep sample offsets and silence gaps', async () => {
  const dir = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'meeting-audio-test-')); const store = new AudioStore(dir);
  try {
    const a = f32ToPcm16(new Float32Array([.5, .25]));
    await store.append('microphone', a, 0); await store.append('system', a, 2); await store.close();
    const wav = await fs.readFile(path.join(dir, 'mixed.wav'));
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF'); assert.equal(wav.readUInt32LE(40), 8);
    assert.deepEqual([...new Int16Array(wav.buffer, wav.byteOffset + 44, 4)], [16384, 8192, 16384, 8192]);
    assert.equal((await fs.stat(path.join(dir, 'microphone.wav'))).size, 48);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('word timing splits a multi-person ASR sentence without changing its evidence ID', () => {
  const segment = { id: 'stable', words: [{ begin_time: 0, end_time: 400, text: '你好', punctuation: '。' }, { begin_time: 500, end_time: 900, text: '收到', punctuation: '。' }] };
  const turns = [{ startMs: 0, endMs: 450, speakerId: 'speaker-1' }, { startMs: 480, endMs: 1000, speakerId: 'speaker-2' }];
  const spans = alignWords(segment, turns); assert.equal(spans.length, 2); assert.equal(spans[0].text, '你好。'); assert.equal(spans[1].speakerId, 'speaker-2'); assert.equal(segment.id, 'stable');
  assert.deepEqual(alignWords({ ...segment, manualSpeaker: 'speaker-1' }, turns), []);
  assert.equal(assignSpeaker({ startMs: 0, endMs: 400, manualSpeaker: null }, turns), null);
});
test('worklet transfer retains offsets and flushes incomplete final frame', async () => {
  let Worklet; const events = [];
  class AudioWorkletProcessor { constructor() { this.port = { postMessage: (message, transfer = []) => { events.push(structuredClone(message, { transfer })); } }; } }
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../app/audio/pcm-worklet.js'), 'utf8'), { AudioWorkletProcessor, Float32Array, registerProcessor: (_name, ctor) => { Worklet = ctor; } });
  const worklet = new Worklet(); worklet.process([[new Float32Array(1700).fill(.25)]]); worklet.port.onmessage({ data: 'flush' });
  assert.equal(events[0].startSample, 0); assert.equal(events[0].pcm.byteLength, 6400); assert.equal(events[1].startSample, 1600); assert.equal(events[1].pcm.byteLength, 400); assert.equal(events[2].flushed, true);
});
test('interrupted recording recovers saved PCM into playable WAV', async () => {
  const root = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'meeting-recovery-test-')); const id = randomUUID(); const dir = path.join(root, id); await fs.mkdir(dir);
  try {
    await fs.writeFile(path.join(dir, 'microphone.pcm'), Buffer.alloc(32000));
    await fs.writeFile(path.join(dir, 'meeting.json'), JSON.stringify({ id, state: 'recording', services: { summary: { message: '正在更新跟随总结' } } }));
    const engine = new MeetingEngine(root, () => ({})); const recovered = await engine.read(id);
    assert.equal(recovered.state, 'interrupted'); assert.equal(recovered.services.summary.error, true); assert.equal((await fs.stat(path.join(dir, 'mixed.wav'))).size, 32044);
    assert.equal(await engine.read(id), recovered);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
