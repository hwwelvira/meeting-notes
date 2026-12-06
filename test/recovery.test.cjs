const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const testPaths = require('./temp-root.cjs');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { DiskAsr } = require('../app/asr-recovery.cjs');
const { MeetingEngine } = require('../app/engine.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('disconnect replays unacknowledged PCM after restart without duplicating confirmed text', async () => {
  const dir = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'asr-replay-'));
  const server = new WebSocketServer({ port: 0 }); await once(server, 'listening');
  let connections = 0; const received = []; let saved;
  server.on('connection', socket => {
    const attempt = connections++; let task; let bytes = 0;
    received[attempt] = [];
    const event = (name, payload) => socket.send(JSON.stringify({ header: { event: name, task_id: task }, payload }));
    socket.on('message', (data, binary) => {
      if (binary) {
        received[attempt].push(Buffer.from(data)); bytes += data.length;
        if (attempt === 0 && bytes === 3200) event('result-generated', { output: { sentence: { sentence_id: 0, sentence_end: true, begin_time: 0, end_time: 100, text: '已确认' } } });
        if (attempt === 0 && bytes >= 6400) socket.terminate();
        return;
      }
      const msg = JSON.parse(data); task = msg.header.task_id;
      if (msg.header.action === 'run-task') event('task-started');
      if (msg.header.action === 'finish-task') {
        event('result-generated', { output: { sentence: { sentence_id: 1, sentence_end: true, begin_time: 0, end_time: bytes / 32, text: '断网后补齐', words: [{ text: '补齐', begin_time: 0, end_time: bytes / 32 }] } } });
        event('task-finished');
      }
    });
  });
  const pcm = Buffer.alloc(9600); for (let i = 0; i < pcm.length; i++) pcm[i] = i % 251;
  const meeting = { state: 'completed', segments: [] };
  const make = m => new DiskAsr({ meeting: m, dir, source: 'microphone', pace: 5,
    config: () => ({ baseUrl: `ws://127.0.0.1:${server.address().port}`, apiKey: 'test' }),
    sentence: s => { if (s.final) m.segments.push(s); }, status: () => {},
    save: async () => { saved = structuredClone(m); await fs.writeFile(path.join(dir, 'checkpoint.json'), JSON.stringify(m)); } });
  try {
    await fs.writeFile(path.join(dir, 'microphone.pcm'), pcm);
    await make(meeting).run();
    assert.equal(saved.asrProgress.microphone.cursor, 3200);
    assert.equal(saved.segments.length, 1);
    const restored = JSON.parse(await fs.readFile(path.join(dir, 'checkpoint.json')));
    await make(restored).run();
    assert.equal(restored.asrProgress.microphone.cursor, pcm.length);
    assert.equal(restored.asrProgress.microphone.pendingMs, 0);
    assert.equal(restored.segments.length, 2);
    assert.equal(restored.segments[1].startMs, 100);
    assert.equal(restored.segments[1].words[0].begin_time, 100);
    assert.deepEqual(Buffer.concat(received[1]), pcm.subarray(3200));
    await make(restored).run(); assert.equal(connections, 2);
  } finally {
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true });
  }
});

test('both tracks recorded offline resume automatically after app restart; finalization waits for replay', async () => {
  const root = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'meeting-offline-'));
  const server = new WebSocketServer({ port: 0 }); await once(server, 'listening');
  let online = false; let dropFirstOnline = true; const completed = [];
  server.on('connection', socket => {
    if (!online) { socket.close(); return; }
    // One restored track fails again: the engine timer must retry it without
    // another user action, while the other track can finish independently.
    if (dropFirstOnline) { dropFirstOnline = false; socket.close(); return; }
    let task; let size = 0;
    socket.on('message', (data, binary) => {
      if (binary) { size += data.length; return; }
      const msg = JSON.parse(data); task = msg.header.task_id;
      const send = (event, payload) => socket.send(JSON.stringify({ header: { event, task_id: task }, payload }));
      if (msg.header.action === 'run-task') send('task-started');
      else if (msg.header.action === 'finish-task') {
        send('result-generated', { output: { sentence: { sentence_id: 0, sentence_end: true, begin_time: 0, end_time: size / 32, text: '恢复后的发言' } } });
        completed.push(size); send('task-finished');
      }
    });
  });
  const config = () => ({ asr: { baseUrl: `ws://127.0.0.1:${server.address().port}`, apiKey: 'test' } });
  let engine = new MeetingEngine(root, config);
  try {
    const m = await engine.begin({ sources: ['microphone', 'system'] });
    for (let i = 0; i < 3; i++) for (const source of m.sources) await engine.frame(m.id, source, new Float32Array(1600).fill(.2).buffer, i * 1600);
    await engine.stop();
    assert.equal(m.state, 'completed'); assert.equal(m.summary, null);
    await engine.shutdown();
    online = true;
    engine = new MeetingEngine(root, config);
    let finalized = 0;
    engine.finishMeeting = async restored => {
      for (const source of restored.sources) assert.equal(restored.asrProgress[source].cursor, 9600);
      assert.equal(restored.segments.length, 2); finalized++;
    };
    const restored = await engine.read(m.id);
    const deadline = Date.now() + 8000;
    while (!finalized && Date.now() < deadline) await delay(50);
    assert.equal(finalized, 1);
    assert.deepEqual(completed.sort(), [9600, 9600]);
    assert.equal(restored.segments.filter(s => s.source === 'microphone').length, 1);
    await engine.recoverAll(); await delay(50); assert.equal(finalized, 1);
  } finally {
    await engine.shutdown();
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true });
  }
});
