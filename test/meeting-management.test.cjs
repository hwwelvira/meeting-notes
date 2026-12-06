const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const testPaths = require('./temp-root.cjs');
const http = require('node:http');
const { once } = require('node:events');
const { MeetingEngine } = require('../app/engine.cjs');
const { FileAsr } = require('../app/file-asr.cjs');
const { summarize } = require('../app/summary.cjs');
const { wavHeader } = require('../app/audio-store.cjs');
const delay = ms => new Promise(r => setTimeout(r, ms));
async function setup(t, config = {}) {
 const root = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'meeting-management-'));
 const e = new MeetingEngine(root, () => ({ asr: { apiKey: 'offline-test' }, ...config }));
 clearInterval(e.recoveryTimer);
 t.after(async () => { await e.shutdown(); const target = path.resolve(root); assert.ok(target.startsWith(path.resolve(testPaths.tmpdir()) + path.sep) && path.basename(target).startsWith('meeting-management-')); await fs.rm(target, { recursive: true, force: true }); });
 const m = await e.begin({ title: 'Synthetic meeting', sources: ['microphone'] });
 return { e, m, root, dir: e.dir(m.id) };
}
test('rename persists safely without changing audio or scheduling API work', async t => {
 const { e, m, dir } = await setup(t);
 await fs.writeFile(path.join(dir, 'microphone.pcm'), Buffer.from([1, 2]));
 await e.renameMeeting(m.id, '  新标题 <safe>  ');
 assert.equal(m.title, '新标题 <safe>');
 assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'meeting.json'))).title, m.title);
 assert.deepEqual(await fs.readFile(path.join(dir, 'microphone.pcm')), Buffer.from([1, 2]));
 await assert.rejects(e.renameMeeting(m.id, '   ')); await assert.rejects(e.renameMeeting(m.id, 'x'.repeat(201)));
 assert.equal(e.recoveries.size, 0); assert.equal(e.fileJobs.size, 0);
});
test('delete active meeting drains pending disk writes, cancels worker and permits new recording', async t => {
 const { e, m, dir } = await setup(t); let stopped = 0;
 e.ensureRecovery = () => {};
 const frame = e.frame(m.id, 'microphone', new Float32Array(1600).buffer, 0);
 e.recoveries.set('synthetic-worker', { meeting: m, stop: async () => { stopped++; }, cancelled: false });
 await e.deleteMeeting(m.id); await frame;
 assert.equal(stopped, 1); assert.equal(e.active, null); assert.equal(e.recoveries.size, 0);
 await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
 await e.save(m); await e.recoverAll(); await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
 await assert.rejects(e.read(m.id), /已删除/);
 const next = await e.begin({ title: 'Next', sources: ['microphone'] }); assert.notEqual(next.id, m.id);
});
test('delete aborts in-flight summary HTTP request and prevents retry or resurrection', async t => {
 let requests = 0, resolveStarted, disconnected = false;
 const started = new Promise(r => resolveStarted = r);
 const server = http.createServer((req, res) => { requests++; req.resume(); res.on('close', () => { disconnected = true; }); resolveStarted(); });
 server.listen(0, '127.0.0.1'); await once(server, 'listening');
 t.after(() => { server.closeAllConnections(); server.close(); });
 const { e, m, dir } = await setup(t, { llm: { apiKey: 'offline-test', model: 'mock', baseUrl: `http://127.0.0.1:${server.address().port}` } });
 m.segments = [{ id: 'synthetic', text: 'Synthetic content', final: true, startMs: 0 }];
 const task = e.summarize(m.id); await started; await e.deleteMeeting(m.id); await task;
 await delay(650); assert.equal(requests, 1); assert.ok(disconnected); assert.equal(e.summaryTask, null);
 await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
});
test('abort during summary retry delay prevents next API call', async () => {
 const controller = new AbortController(); let calls = 0;
 const server = http.createServer((req, res) => { calls++; req.resume(); res.end('{}'); });
 server.listen(0, '127.0.0.1'); await once(server, 'listening');
 try {
  await assert.rejects(summarize({ apiKey: 'offline-test', model: 'mock', baseUrl: `http://127.0.0.1:${server.address().port}` }, { segments: [{ id: 's', text: 'Synthetic', final: true, startMs: 0 }], speakers: {} }, 'live', event => { if (event === 'summary.retry') controller.abort(); }, controller.signal));
  await delay(550); assert.equal(calls, 1);
 } finally { server.closeAllConnections(); server.close(); }
});
for (const phase of ['upload', 'submit', 'poll', 'result']) test(`delete aborts file ASR ${phase} and prevents subsequent requests`, async t => {
 const { e, m, dir } = await setup(t, { postAsr: { enabled: true } });
 m.state = 'completed';
 await fs.writeFile(path.join(dir, 'mixed.wav'), Buffer.concat([wavHeader(3200), Buffer.alloc(3200)]));
 if (['poll', 'result'].includes(phase)) m.fileAsr = { state: 'pending', taskId: 'synthetic-task', submittedAt: Date.now() };
 let resolveStarted, cancelled = false, count = 0;
 const started = new Promise(r => resolveStarted = r);
 const respond = data => new Response(JSON.stringify(data));
 e.fileAsr = new FileAsr({ fetcher: async (url, options) => {
  count++;
  const actual = url.includes('/uploads?') ? 'policy' : url.includes('/transcription') ? 'submit' : url.includes('/tasks/') ? 'poll' : url.includes('result.') ? 'result' : 'upload';
  if (actual === phase) return new Promise((resolve, reject) => { options.signal.addEventListener('abort', () => { cancelled = true; reject(options.signal.reason); }, { once: true }); resolveStarted(); });
  if (actual === 'policy') return respond({ data: { upload_host: 'https://test.oss-cn-beijing.aliyuncs.com', upload_dir: 'synthetic', max_file_size_mb: 1 } });
  if (actual === 'upload') return new Response('');
  if (actual === 'poll') return respond({ output: { task_status: 'SUCCEEDED', results: [{ subtask_status: 'SUCCEEDED', transcription_url: 'https://result.oss-cn-beijing.aliyuncs.com/result' }] } });
  throw new Error('Unexpected request');
 } });
 const task = e.processFileAsr(m); await started; const before = count;
 await e.deleteMeeting(m.id); await task; await e.recoverAll();
 assert.ok(cancelled); assert.equal(count, before); assert.equal(e.fileTasks.size, 0);
 await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
});
test('deletion marker blocks restart processing and deletion does not affect another meeting', async t => {
 const { e, m, dir, root } = await setup(t);
 m.state = 'completed'; clearInterval(e.summaryTimer); await e.save(m);
 const other = await e.begin({ title: 'Keep', sources: ['microphone'] });
 await e.deleteMeeting(m.id); assert.equal(e.active.id, other.id); assert.equal((await e.read(other.id)).title, 'Keep');
 const markerDir = e.dir(m.id); await fs.mkdir(markerDir); await fs.writeFile(path.join(markerDir, '.deleted'), 'deleted');
 const restarted = new MeetingEngine(root, () => ({}));
 try { assert.equal((await restarted.list()).some(x => x.id === m.id), false); assert.ok([...restarted.recoveries.values()].every(r => r.meeting.id !== m.id)); }
 finally { await restarted.shutdown(); }
 assert.throws(() => e.deleteMeeting('../outside')); assert.ok(await fs.stat(e.dir(other.id)));
});

test('delete disconnects the real realtime WebSocket and does not reconnect', async t => {
 const { WebSocketServer } = require('ws');
 const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await once(server, 'listening');
 let connections = 0, closed = false, resolveAudio; const audio = new Promise(r => resolveAudio = r);
 server.on('connection', socket => { connections++; socket.on('close', () => { closed = true; }); socket.on('message', (data, binary) => {
  if (binary) { resolveAudio(); return; }
  const msg = JSON.parse(data); if (msg.header.action === 'run-task') socket.send(JSON.stringify({ header: { event: 'task-started', task_id: msg.header.task_id } }));
 }); });
 t.after(() => { for (const s of server.clients) s.terminate(); server.close(); });
 const { e, m } = await setup(t, { asr: { apiKey: 'offline-test', baseUrl: `ws://127.0.0.1:${server.address().port}` } });
 await e.frame(m.id, 'microphone', new Float32Array(1600).buffer, 0); await audio;
 await e.deleteMeeting(m.id); await delay(100); await e.recoverAll();
 assert.ok(closed); assert.equal(connections, 1); assert.equal(e.recoveries.size, 0);
});
