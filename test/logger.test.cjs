const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const testPaths = require('./temp-root.cjs');
const path = require('node:path');
const { Logger } = require('../app/logger.cjs');
const { summarize } = require('../app/summary.cjs');
test('logs rotate within disk limits, cap large records, redact credentials and expire', () => {
  const dir = fs.mkdtempSync(path.join(testPaths.tmpdir(), 'meeting-log-'));
  try {
    const log = new Logger(dir, { maxBytes: 4096, files: 3, maxRecordBytes: 1024 });
    log.setSecrets(['private-credential']);
    log.write('failure', { apiKey: 'private-credential', error: new Error('private-credential Bearer abc sk-testsecret') });
    let raw = fs.readFileSync(log.file(), 'utf8');
    assert.ok(!raw.includes('private-credential')); assert.ok(!raw.includes('sk-testsecret')); assert.ok(raw.includes('stack'));
    for (let i = 0; i < 100; i++) log.write('response', { i, content: '中'.repeat(50000) });
    assert.equal(fs.readdirSync(dir).length, 3);
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name); assert.ok(fs.statSync(file).size <= 4096);
      for (const line of fs.readFileSync(file, 'utf8').trim().split('\n')) { assert.ok(Buffer.byteLength(line) + 1 <= 1024); JSON.parse(line); }
    }
    const old = new Date(Date.now() - 8 * 86400000); fs.utimesSync(log.file(2), old, old);
    new Logger(dir, { files: 3 }); assert.equal(fs.existsSync(log.file(2)), false);
    fs.rmSync(dir, { recursive: true }); log.write('disk-unavailable'); assert.equal(log.failed, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('summary format failure logs correlated response and truncation cause without a real API call', async () => {
  const previous = global.fetch; const events = [];
  global.fetch = async () => new Response(JSON.stringify({ id: 'response-1', choices: [{ finish_reason: 'length', message: { content: '{"overview":"unfinished' } }], usage: { completion_tokens: 3000 } }), { headers: { 'x-request-id': 'req-1' } });
  try {
    await assert.rejects(summarize({ apiKey: 'secret', baseUrl: 'https://example.com/v1', model: 'test' }, { segments: [{ id: 's1', text: '测试', final: true, startMs: 0 }], speakers: {} }, 'final', (event, data) => events.push({ event, data })), /长度上限/);
    const request = events.find(e => e.event === 'summary.request');
    const response = events.find(e => e.event === 'summary.response');
    assert.equal(request.data.callId, response.data.callId);
    assert.equal(response.data.finishReason, 'length');
    assert.ok(events.some(e => e.event === 'summary.parse_error'));
    assert.ok(!JSON.stringify(events).includes('secret'));
  } finally { global.fetch = previous; }
});
