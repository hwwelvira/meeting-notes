const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { FunAsrSession } = require('../app/asr.cjs');
test('startup waits for ready, final text survives finish-task, word timestamps retained', async () => {
  const server = new WebSocketServer({ port: 0 }); await once(server, 'listening');
  const outputs = []; let total = 0, ready = false;
  server.on('connection', socket => {
    let task;
    socket.on('message', (data, binary) => {
      if (binary) { assert.ok(ready); total += data.length; return; }
      const msg = JSON.parse(data); task = msg.header.task_id;
      if (msg.header.action === 'run-task') setTimeout(() => { ready = true; socket.send(JSON.stringify({ header: { event: 'task-started', task_id: task } })); }, 30);
      else if (msg.header.action === 'finish-task') {
        socket.send(JSON.stringify({ header: { event: 'result-generated', task_id: task }, payload: { output: { sentence: { sentence_id: 1, sentence_end: true, begin_time: 0, end_time: 100, text: '结束前的最后一句', words: [{ text: '结束', begin_time: 0, end_time: 80 }] } } } }));
        socket.send(JSON.stringify({ header: { event: 'task-finished', task_id: task } }));
      }
    });
  });
  const session = new FunAsrSession({ baseUrl: `ws://127.0.0.1:${server.address().port}`, apiKey: 'test' }, s => outputs.push(s), () => {});
  try { session.push(Buffer.alloc(3200)); assert.equal(await session.close(), true); assert.equal(total, 3200); assert.equal(outputs[0].text, '结束前的最后一句'); assert.equal(outputs[0].words[0].end_time, 80); }
  finally { session.socket.terminate(); await new Promise(resolve => server.close(resolve)); }
});
test('unexpected server close is surfaced instead of silently losing the stream', async () => {
  const server = new WebSocketServer({ port: 0 }); await once(server, 'listening');
  server.on('connection', socket => socket.close()); const statuses = [];
  const session = new FunAsrSession({ baseUrl: `ws://127.0.0.1:${server.address().port}`, apiKey: 'test' }, () => {}, (message, error) => statuses.push({ message, error }));
  try { assert.equal(await session.completion, false); assert.equal(session.state, 'failed'); assert.ok(statuses.some(x => x.error)); }
  finally { await new Promise(resolve => server.close(resolve)); }
});
