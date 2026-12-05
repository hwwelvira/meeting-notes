// Optional speaker feature. The single-speaker release does not load this module.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { randomUUID } = require('node:crypto');
const { wavHeader } = require('./audio-store.cjs');
const { priority } = require('node:os').constants;
const { setPriority } = require('node:os');
const { stabilize, assignSpeaker, alignWords } = require('./speakers.cjs');
async function snapshotTrack(dir, source) {
  if (!['system', 'microphone'].includes(source)) throw new Error('无效人物音轨');
  const raw = path.join(dir, source + '.pcm');
  const size = (await fsp.stat(raw)).size;
  const dest = path.join(dir, 'diarization-' + source + '.wav');
  const output = await fsp.open(dest + '.part', 'w');
  try {
    await output.write(wavHeader(size));
    if (size) for await (const chunk of fs.createReadStream(raw, { start: 0, end: size - 1 })) await output.write(chunk);
  } finally { await output.close(); }
  await fsp.rename(dest + '.part', dest); return dest;
}
class SpeakerFeature {
  worker() {
    if (this.python && !this.python.killed) return this.python;
    const executable = path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe');
    if (!fs.existsSync(executable)) throw new Error('人物识别环境未安装，请运行 setup.cmd');
    this.python = spawn(executable, ['-u', path.join(__dirname, 'diarize.py')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const child = this.python;
    if (child.pid) { try { setPriority(child.pid, priority.PRIORITY_BELOW_NORMAL); } catch {} }
    readline.createInterface({ input: child.stdout }).on('line', line => { try { const response = JSON.parse(line); const request = this.workerRequests.get(response.id); if (request) { clearTimeout(request.timer); this.workerRequests.delete(response.id); response.error ? request.reject(new Error(response.error)) : request.resolve({ turns: response.turns, diagnostics: response.diagnostics }); } } catch {} });
    child.stderr.on('data', data => this.log('speakers.stderr', { text: data.toString('utf8', 0, 8000) }, 'warn'));
    let exited = false;
    const fail = detail => { if (exited) return; this.log('speakers.worker_exit', { detail }, 'warn'); exited = true; if (this.python === child) this.python = null; for (const r of this.workerRequests.values()) { clearTimeout(r.timer); r.reject(new Error('人物识别进程退出，请重试')); } this.workerRequests.clear(); };
    child.on('error', fail); child.on('exit', fail); return child;
  }
  infer(file, speakers) {
    const child = this.worker(); const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.workerRequests.delete(id); child.kill(); reject(new Error('人物识别超时，可保留录音后重试')); }, 20 * 60 * 1000);
      this.workerRequests.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, path: file, speakers }) + '\n');
    });
  }
  diarize(m, final = false) {
    if (this.shuttingDown) return Promise.resolve();
    if (this.diarTask) return final ? this.diarTask.then(() => this.diarize(m, true)) : this.diarTask;
    if (!final && (!m.segments.length || this.diarCounts.get(m.id) === m.segments.length)) return Promise.resolve();
    if (m.durationMs < 1000) return Promise.resolve();
    const task = (async () => {
      this.status('speakers', final ? '正在进行完整人物校正' : '正在更新人物标签', false, m);
      const source = m.diarizationSource || (m.sources.includes('system') ? 'system' : 'microphone');
      if (m === this.active) await this.frames;
      const file = await snapshotTrack(this.dir(m.id), source);
      const startedAt = Date.now(); this.log('speakers.start', { meetingId: m.id, final, durationMs: m.durationMs, requestedSpeakers: m.speakerCount });
      const count = m.segments.length; const result = await this.infer(file, m.speakerCount); const raw = result.turns; m.speakerDiagnostics = { ...result.diagnostics, source }; this.log('speakers.consolidation', { meetingId: m.id, ...m.speakerDiagnostics }); this.log('speakers.complete', { meetingId: m.id, elapsedMs: Date.now() - startedAt, turns: raw.length, clusters: new Set(raw.map(t => t.cluster)).size }); this.diarCounts.set(m.id, count);
      const stable = stabilize(raw, m.turns, m.nextSpeaker); m.turns = stable.turns; m.nextSpeaker = stable.nextId;
      for (const t of m.turns) if (!m.speakers[t.speakerId]) m.speakers[t.speakerId] = `说话人 ${t.speakerId.split('-')[1]}`;
      const visible = new Set([...m.turns.map(t => t.speakerId), ...m.segments.filter(s => s.manualSpeaker).map(s => s.manualSpeaker)]);
      m.speakerArchive ||= {};
      for (const id of Object.keys(m.speakers)) if (!visible.has(id)) { m.speakerArchive[id] = m.speakers[id]; delete m.speakers[id]; }
      let changed = false; for (const s of m.segments) { const applicable = s.source === source ? m.turns : []; const next = assignSpeaker(s, applicable); const spans = alignWords(s, applicable); if (next !== s.speakerId || JSON.stringify(spans) !== JSON.stringify(s.speakerSpans || [])) changed = true; s.speakerId = next; s.speakerSpans = spans; }
      if (changed) m.revision++; this.status('speakers', `${final ? '会后校正完成' : '临时标签已更新'} · ${new Set(m.turns.map(t => t.speakerId)).size} 个声音标签${result.diagnostics?.deferredClusters ? ' · 部分短发言待确认' : ''}`, false, m); await this.save(m); this.notify(m);
    })().catch(error => { this.status('speakers', `人物识别失败：${error.message}`, true, m); return this.save(m); }).finally(() => { if (this.diarTask === task) this.diarTask = null; });
    this.diarTask = task; return task;
  }
}
module.exports.install = Engine => { for (const name of ['worker', 'infer', 'diarize']) Object.defineProperty(Engine.prototype, name, Object.getOwnPropertyDescriptor(SpeakerFeature.prototype, name)); };

module.exports.snapshotTrack = snapshotTrack;
