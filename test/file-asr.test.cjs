const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const testPaths = require('./temp-root.cjs');
const { FileAsr, parseResult, baseUrl } = require('../app/file-asr.cjs');
const { MeetingEngine } = require('../app/engine.cjs');
const { wavHeader } = require('../app/audio-store.cjs');
const cfg = { enabled: true, apiKey: 'fake-offline-key' };
const result = { transcripts: [{ channel_id: 0, sentences: [{ begin_time: 0, end_time: 1000, text: '你好', speaker_id: 0 }, { begin_time: 1000, end_time: 2000, text: '好', speaker_id: 1 }] }] };
const respond = data => new Response(JSON.stringify(data));
function meeting() { return { state: 'completed', durationMs: 2000, revision: 1, segments: [{ id: 'realtime-1', text: '原始记录', final: true }], speakers: {}, services: {}, summaries: [], summary: { overview: '旧总结' } }; }
test('disabled cloud processing performs zero requests', async () => {
 const client = new FileAsr({ fetcher: () => { throw new Error('network prohibited'); } });
 assert.equal(await client.step(meeting(), '', { enabled: false }, async () => {}), 'disabled');
});
test('disk-backed upload, submit, restart polling and result preserve realtime without resubmission', async () => {
 const dir = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'file-asr-')); const m = meeting(); let saved, calls = [];
 const save = async () => { saved = structuredClone(m); };
 const mock = async (url, options) => {
  calls.push(url);
  if (url.includes('/uploads?')) return respond({ data: { upload_host: 'https://test.oss-cn-beijing.aliyuncs.com', upload_dir: 'temporary', oss_access_key_id: 'fake', signature: 'fake', policy: 'fake', x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true' } });
  if (url.includes('test.oss')) { assert.equal(options.body.get('file').size, 64044); assert.equal(options.headers, undefined); return new Response(''); }
  if (url.includes('/transcription')) { const b = JSON.parse(options.body); assert.equal(b.model, 'fun-asr'); assert.equal(b.parameters.diarization_enabled, true); assert.ok(b.input.file_urls[0].startsWith('oss://')); return respond({ output: { task_id: 'offline-task' } }); }
  if (url.includes('/tasks/')) return respond({ output: { task_status: 'SUCCEEDED', results: [{ subtask_status: 'SUCCEEDED', transcription_url: 'https://result.oss-cn-beijing.aliyuncs.com/result' }] } });
  assert.equal(options.headers, undefined); return respond(result);
 };
 try {
  await fs.writeFile(path.join(dir, 'mixed.wav'), Buffer.concat([wavHeader(64000), Buffer.alloc(64000)]));
  assert.equal(await new FileAsr({ fetcher: mock }).step(m, dir, cfg, save), 'pending');
  assert.equal(saved.fileAsr.taskId, 'offline-task');
  const restarted = structuredClone(saved);
  assert.equal(await new FileAsr({ fetcher: mock }).step(restarted, dir, cfg, async () => {}), 'done');
  assert.equal(calls.filter(x => x.includes('/transcription')).length, 1);
  assert.equal(restarted.realtimeSegments[0].text, '原始记录'); assert.equal(restarted.segments.length, 2); assert.equal(restarted.summary.stale, true);
  assert.equal(await new FileAsr({ fetcher: () => assert.fail('duplicate call') }).step(restarted, dir, cfg, async () => {}), 'done');
 } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('uncertain submit is never retried automatically; failed subtask preserves original', async () => {
 const m = meeting(); m.fileAsr = { state: 'submitting' };
 const client = new FileAsr({ fetcher: () => assert.fail('must not call') });
 assert.equal(await client.step(m, '', cfg, async () => {}), 'uncertain');
 assert.equal(await client.step(m, '', cfg, async () => {}), 'uncertain');
 const failed = meeting(); failed.fileAsr = { state: 'pending', taskId: 'x', submittedAt: Date.now() };
 const fail = new FileAsr({ fetcher: async () => respond({ output: { task_status: 'SUCCEEDED', results: [{ subtask_status: 'FAILED', code: 'FILE_DOWNLOAD_FAILED' }] } }) });
 assert.equal(await fail.step(failed, '', cfg, async () => {}), 'failed'); assert.equal(failed.segments[0].id, 'realtime-1');
});
test('invalid speaker result and untrusted endpoint rejected', () => {
 assert.throws(() => parseResult({ transcripts: [{ channel_id: 0, sentences: [{ begin_time: 0, end_time: 2, text: 'a' }] }] }), /说话人/);
 assert.throws(() => baseUrl('https://example.com/api/v1'), /阿里云/);
});
test('engine final summary waits for cloud result, retries polling and summarizes updated speakers once', async () => {
 const root = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'cloud-engine-'));
 const engine = new MeetingEngine(root, () => ({ asr: { apiKey: 'fake' }, postAsr: { enabled: true } })); clearInterval(engine.recoveryTimer);
 const m = { ...meeting(), cloudPostEnabled: true, id: '11111111-1111-1111-1111-111111111111' }; await fs.mkdir(engine.dir(m.id)); engine.cache.set(m.id, m);
 let steps = 0, summaries = 0;
 engine.fileAsr = { step: async () => { if (++steps === 1) throw new Error('offline'); if (steps === 2) return 'pending'; m.segments = parseResult(result); m.speakers = { 'cloud-1': '人物一', 'cloud-2': '人物二' }; m.revision++; m.fileAsr.state = 'done'; return 'done'; } };
 engine.summarize = async () => { summaries++; assert.equal(m.segments[1].speakerId, 'cloud-2'); };
 try {
  await engine.checkRecovered(m); assert.equal(summaries, 0);
  await engine.checkRecovered(m); assert.equal(summaries, 0);
  await engine.checkRecovered(m); assert.equal(summaries, 1);
  await engine.checkRecovered(m); assert.equal(summaries, 1);
 } finally { await engine.shutdown(); await fs.rm(root, { recursive: true, force: true }); }
});
test('opening historical meetings never automatically uploads them after enabling cloud diarization', async () => {
 const root = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'historical-cloud-'));
 const engine = new MeetingEngine(root, () => ({ postAsr:{enabled:true}, asr:{apiKey:'unused'} })); clearInterval(engine.recoveryTimer);
 const m = {...meeting(), id:'44444444-4444-4444-8444-444444444444'};
 engine.cache.set(m.id,m); engine.fileAsr.step=async()=>assert.fail('historical upload');
 try { await engine.recoverAll(); assert.equal(m.fileAsr,undefined); }
 finally {await engine.shutdown();await fs.rm(root,{recursive:true,force:true});}
});
