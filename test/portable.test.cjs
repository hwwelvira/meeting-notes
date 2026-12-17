const { tmpdir } = require('./temp-root.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pack, unpack } = require('../app/portable.cjs');
const { wavHeader } = require('../app/audio-store.cjs');
const { MeetingEngine } = require('../app/engine.cjs');

test('offline package preserves citations, strips private state and rejects damage', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'portable-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sample.meeting');
  const wav = Buffer.concat([wavHeader(320000), Buffer.alloc(320000)]);
  await fs.writeFile(path.join(dir, 'mixed.wav'), wav);
  const createdAt = new Date().toISOString();
  const row = { id: 'private-row', startMs: 3000, endMs: 9000, text: 'sample' };
  const summary = { kind: 'final', overview: '【考试速览】示例', createdAt,
    decisions: [{ text: 'topic', evidence: [row.id] }] };
  const m = { title: '../example', createdAt, state: 'completed', segments: [row],
    realtimeSegments: [row], summary, cloudPostEnabled: true, fileAsr: { task: 'private-task' },
    asrProgress: { cursor: 4 }, services: { note: 'private-note' } };
  await pack(m, dir, file);
  const bytes = await fs.readFile(file);
  assert.equal(bytes.includes('private-'), false);
  const root = path.join(dir, 'meetings');
  const engine = new MeetingEngine(root, () => { throw Error('unexpected cloud access'); });
  try {
    const imported = await unpack(file, root);
    const copy = await engine.read(imported.id);
    assert.equal(copy.imported, true);
    assert.equal(copy.durationMs, 10000);
    assert.equal(copy.realtimeSegments[0].text, row.text);
    assert.equal(copy.summary.decisions[0].evidence[0], copy.segments[0].id);
    assert.deepEqual(await fs.readFile(path.join(root, copy.id, 'mixed.wav')), wav);
    assert.notEqual((await unpack(file, root)).id, copy.id);
    await engine.recoverAll();
    assert.equal(engine.recoveries.size, 0);
    bytes[bytes.length - 50] ^= 1;
    await fs.writeFile(file, bytes);
    await assert.rejects(unpack(file, root));
    await fs.writeFile(file, bytes.subarray(0, 9));
    await assert.rejects(unpack(file, root));
    assert.equal((await fs.readdir(root)).length, 2);
  } finally { await engine.shutdown(); }
});
