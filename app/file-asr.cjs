const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const BASE = 'https://dashscope.aliyuncs.com/api/v1';
function baseUrl(value = BASE) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !/^(dashscope(?:-intl)?\.aliyuncs\.com|[a-zA-Z0-9-]+\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com)$/.test(u.hostname) || u.port || u.pathname.replace(/\/$/, '') !== '/api/v1') throw new Error('会后接口请填写阿里云 /api/v1 地址');
  return u.href.replace(/\/$/, '');
}
async function json(response, limit = 16 * 1024 * 1024) {
  if (!response.ok) { await response.body?.cancel(); const e = new Error(`Fun-ASR HTTP ${response.status}`); e.permanent = response.status < 500 && ![408, 429].includes(response.status); throw e; }
  let size = 0; const chunks = [];
  for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw new Error('会后响应过大，原始记录已保留'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function parseResult(data) {
  if (!Array.isArray(data.transcripts) || data.transcripts.length !== 1 || data.transcripts[0].channel_id !== 0 || !Array.isArray(data.transcripts[0].sentences)) throw new Error('会后结果格式不正确');
  return data.transcripts[0].sentences.map((s, i) => {
    if (!Number.isFinite(s.begin_time) || !Number.isFinite(s.end_time) || s.begin_time < 0 || s.end_time <= s.begin_time || typeof s.text !== 'string' || !Number.isInteger(s.speaker_id) || s.speaker_id < 0) throw new Error('会后结果缺少有效时间戳或说话人');
    return { id: `file-${i}`, startMs: s.begin_time, endMs: s.end_time, text: s.text, speakerId: `cloud-${s.speaker_id + 1}`, source: 'mixed', final: true, words: s.words || [], speakerSpans: [] };
  }).sort((a, b) => a.startMs - b.startMs);
}
class FileAsr {
  constructor({ fetcher = (...args) => fetch(...args) } = {}) { this.fetch = fetcher; this.scope = new AsyncLocalStorage(); }
  async request(url, options = {}) { const signal = AbortSignal.any([AbortSignal.timeout(120000), ...[this.scope.getStore(), options.signal].filter(Boolean)]); signal.throwIfAborted(); const response = await this.fetch(url, { redirect: 'error', ...options, signal }); signal.throwIfAborted(); return response; }
  async upload(file, config) {
    const base = baseUrl(config.baseUrl);
    const p = (await json(await this.request(base + '/uploads?action=getPolicy&model=fun-asr', { headers: { Authorization: `Bearer ${config.apiKey}` } }), 65536)).data;
    const host = new URL(p.upload_host);
    if (host.protocol !== 'https:' || !host.hostname.endsWith('.aliyuncs.com')) throw new Error('无效上传目标');
    const size = (await fs.promises.stat(file)).size;
    if (size <= 44 || size > Math.min(1024 ** 3, (Number(p.max_file_size_mb) || 1024) * 1024 ** 2)) throw new Error('录音为空或超过上传大小限制');
    const name = randomUUID() + '.wav', key = p.upload_dir + '/' + name;
    const form = new FormData();
    for (const [k, v] of Object.entries({ OSSAccessKeyId: p.oss_access_key_id, Signature: p.signature, policy: p.policy, 'x-oss-object-acl': p.x_oss_object_acl, 'x-oss-forbid-overwrite': p.x_oss_forbid_overwrite, key, success_action_status: '200' })) form.append(k, String(v));
    // Disk-backed Blob avoids loading a long meeting into RAM.
    form.append('file', await fs.openAsBlob(file, { type: 'audio/wav' }), name);
    const r = await this.request(host.href, { method: 'POST', body: form });
    await r.body?.cancel(); if (!r.ok) throw new Error(`录音上传失败 HTTP ${r.status}`);
    return 'oss://' + key;
  }
  step(m, dir, config, save, signal) { return this.scope.run(signal, () => this.stepImpl(m, dir, config, async () => { signal?.throwIfAborted(); await save(); })); }
  async stepImpl(m, dir, config, save) {
    this.scope.getStore()?.throwIfAborted();
    if (!config.enabled) return 'disabled';
    if (!config.apiKey) throw new Error('会后分人需要百炼 API Key');
    const base = baseUrl(config.baseUrl);
    const j = m.fileAsr ||= { state: 'new', attempts: 0 };
    if (j.state === 'done') return 'done';
    if (['failed', 'uncertain'].includes(j.state)) return j.state;
    if (j.nextAt > Date.now()) return 'pending';
    if (j.state === 'submitting') { j.state = 'uncertain'; j.error = '提交结果未知，请检查百炼任务记录，未自动重复提交'; await save(); return j.state; }
    if (!j.taskId) {
      if (m.durationMs > 7200000) { j.state = 'failed'; j.error = '当前会后分人支持最多 2 小时录音，原始转写已保留'; await save(); return 'failed'; }
      j.state = 'uploading'; await save();
      const url = await this.upload(path.join(dir, 'mixed.wav'), config);
      j.state = 'submitting'; j.baseUrl = base; await save();
      try {
        const result = await json(await this.request(base + '/services/audio/asr/transcription', { method: 'POST', headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable', 'X-DashScope-OssResourceResolve': 'enable' }, body: JSON.stringify({ model: 'fun-asr', input: { file_urls: [url] }, parameters: { channel_id: [0], diarization_enabled: true, ...(m.speakerCount >= 2 ? { speaker_count: m.speakerCount } : {}) } }) }), 65536);
        if (!result.output?.task_id) throw new Error('未收到会后任务编号');
        j.taskId = result.output.task_id; j.requestId = result.request_id; j.state = 'pending'; j.submittedAt = Date.now(); j.attempts = 0; await save();
      } catch (e) { j.state = e.permanent ? 'failed' : 'uncertain'; j.error = e.permanent ? e.message : '提交结果未知，未自动重复提交；请检查百炼任务记录'; await save(); throw e; }
      return 'pending';
    }
    if (Date.now() - j.submittedAt > 23 * 3600000) { j.state = 'failed'; j.error = '任务结果即将或已经过期，请检查百炼记录'; await save(); return 'failed'; }
    const data = await json(await this.request(baseUrl(j.baseUrl) + '/tasks/' + encodeURIComponent(j.taskId), { headers: { Authorization: `Bearer ${config.apiKey}` } }), 65536);
    const out = data.output;
    if (['PENDING', 'RUNNING'].includes(out?.task_status)) { j.nextAt = Date.now() + 5000; await save(); return 'pending'; }
    const result = out?.results?.[0];
    if (out?.task_status !== 'SUCCEEDED' || result?.subtask_status !== 'SUCCEEDED') { j.state = 'failed'; j.error = `会后识别失败：${result?.code || out?.task_status || 'INVALID_RESULT'}`; await save(); return 'failed'; }
    const url = new URL(result.transcription_url);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.aliyuncs.com')) throw new Error('无效结果地址');
    // Never forward the API key to a signed result URL.
    const segments = parseResult(await json(await this.request(url.href)));
    if (!segments.length && m.segments.length) throw new Error('会后结果为空，保留实时转写');
    m.realtimeSegments ||= structuredClone(m.segments);
    m.realtimeSpeakers ||= structuredClone(m.speakers);
    m.segments = segments;
    m.speakers = Object.fromEntries([...new Set(segments.map(s => s.speakerId))].map(id => [id, m.speakers[id] || `说话人 ${id.split('-')[1]}`]));
    m.turns = segments.map(({ startMs, endMs, speakerId }) => ({ startMs, endMs, speakerId }));
    m.revision++; if (m.summary) m.summary.stale = true;
    j.state = 'done'; j.completedAt = Date.now(); delete j.error; await save(); return 'done';
  }
}
module.exports = { FileAsr, parseResult, baseUrl, BASE };
