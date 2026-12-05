const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize, parseSummary } = require('../app/summary.cjs');
const valid = { overview: '测试概述', decisions: [], actions: [], questions: [] };
const config = { apiKey: 'test', baseUrl: 'https://example.com/v1', model: 'test' };
const meeting = { segments: [{ id: 's1', final: true, text: '测试', startMs: 0 }], speakers: {} };
const response = (content, finish_reason = 'stop') => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason }] }));
test('summary accepts fenced or prefixed JSON but rejects incomplete schemas and handles quoted braces', () => {
  assert.deepEqual(parseSummary('以下是结果：\n```json\n' + JSON.stringify(valid) + '\n```'), valid);
  assert.equal(parseSummary(JSON.stringify({ ...valid, overview: '包含 } 和 " 引号' })).overview, '包含 } 和 " 引号');
  for (const text of ['null', '[]', '{}', '{"overview":"缺字段"}', '']) assert.throws(() => parseSummary(text));
});
test('truncated summary automatically regenerates with larger budget and retains valid evidence only', async () => {
  const original = global.fetch; const requests = [];
  global.fetch = async (_url, args) => { requests.push(JSON.parse(args.body)); return requests.length === 1 ? response('{', 'length') : response(JSON.stringify({ ...valid, decisions: [{ text: '决策', evidence: ['s1', 'invented'] }] })); };
  try {
    const result = await summarize(config, meeting, 'final');
    assert.equal(requests.length, 2); assert.equal(requests[0].response_format.type, 'json_object');
    assert.equal(requests[1].max_tokens, 6000); assert.deepEqual(result.decisions[0].evidence, ['s1']);
  } finally { global.fetch = original; }
});
test('unsupported JSON mode falls back; authentication errors do not retry', async () => {
  const original = global.fetch; const requests = [];
  global.fetch = async (_url, args) => { requests.push(JSON.parse(args.body)); return requests.length === 1 ? new Response('response_format json_object unsupported', { status: 400 }) : response(JSON.stringify(valid)); };
  try {
    await summarize(config, meeting, 'live'); assert.equal(requests.length, 2); assert.equal(requests[1].response_format, undefined);
    let count = 0; global.fetch = async () => { count++; return new Response('Unauthorized', { status: 401 }); };
    await assert.rejects(summarize(config, meeting, 'final'), /配置/); assert.equal(count, 1);
  } finally { global.fetch = original; }
});
test('invalid schema retries at most three calls', async () => {
  const original = global.fetch; let count = 0;
  global.fetch = async () => { count++; return response('{}'); };
  try { await assert.rejects(summarize(config, meeting, 'final'), /自动重试已用尽/); assert.equal(count, 3); }
  finally { global.fetch = original; }
});
