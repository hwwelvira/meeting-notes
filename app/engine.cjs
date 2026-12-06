const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { AudioStore, mixPcm, exportTracks } = require('./audio-store.cjs');
const { f32ToPcm16 } = require('./asr.cjs');
const { SPEAKERS_ENABLED } = require('./features.cjs');
const speakerTools = SPEAKERS_ENABLED ? require('./speakers.cjs') : null;
const { summarize } = require('./summary.cjs');
const { FileAsr } = require('./file-asr.cjs');
const { DiskAsr } = require('./asr-recovery.cjs');

class MeetingEngine extends EventEmitter {
  constructor(root, credentials, logger = null) {
    super(); this.deleted = new Set(); this.controllers = new Map(); this.fileTasks = new Map(); this.deletions = new Map(); this.logger = logger; this.root = root; this.credentials = credentials; this.active = null; this.frames = Promise.resolve(); this.saves = new Map(); this.workerRequests = new Map(); this.pendingFrames = 0; this.cache = new Map(); this.diarCounts = new Map(); this.shuttingDown = false;
    fs.mkdirSync(root, { recursive: true });
    this.fileAsr = new FileAsr(); this.fileJobs = new Set(); this.recoveries = new Map();
    this.recoveryTimer = setInterval(() => { void this.recoverAll().catch(() => {}); }, 3000);
    this.recoveryTimer.unref();
  }
  log(event, data = {}, level = 'info') { this.logger?.write(event, data, level); }
  dir(id) { if (!/^[\da-f-]{36}$/.test(id)) throw new Error('无效会议 ID'); return path.join(this.root, id); }
  signal(id) { if (!this.controllers.has(id)) this.controllers.set(id, new AbortController()); if (this.deleted.has(id)) this.controllers.get(id).abort(); return this.controllers.get(id).signal; }
  save(m) {
    if (this.deleted.has(m.id)) return Promise.resolve();
    m.updatedAt = new Date().toISOString(); const json = JSON.stringify(m, null, 2); const dir = this.dir(m.id);
    const previous = this.saves.get(m.id) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => { if (this.deleted.has(m.id)) return; await fsp.writeFile(path.join(dir, 'meeting.json.tmp'), json); await fsp.rename(path.join(dir, 'meeting.json.tmp'), path.join(dir, 'meeting.json')); });
    this.saves.set(m.id, next); return next;
  }
  notify(m = this.active) { if (m && !this.deleted.has(m.id)) this.emit('meeting', JSON.parse(JSON.stringify(m))); }
  status(key, message, error = false, m = this.active) {
    if (!m || this.deleted.has(m.id)) return; const old = m.services[key]; if (old?.message !== message || !!old?.error !== !!error) this.log('service.status', { meetingId: m.id, service: key, message, error }, error ? 'error' : 'info'); m.services[key] = { message, error }; this.notify(m);
  }
  async list() {
    const entries = await fsp.readdir(this.root, { withFileTypes: true }); const meetings = [];
    for (const e of entries) if (e.isDirectory() && /^[\da-f-]{36}$/.test(e.name)) {
      try { const m = await this.read(e.name); meetings.push({ id: m.id, title: m.title, createdAt: m.createdAt, state: m.state, durationMs: m.durationMs }); } catch {}
    }
    return meetings.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async read(id) {
    if (this.deleted.has(id) || fs.existsSync(path.join(this.dir(id), '.deleted'))) throw new Error('会议已删除');
    if (this.active?.id === id) return this.active;
    if (this.cache.has(id)) return this.cache.get(id);
    const m = JSON.parse(await fsp.readFile(path.join(this.dir(id), 'meeting.json'), 'utf8'));
    if (['recording', 'paused', 'stopping'].includes(m.state)) {
      m.state = 'interrupted'; m.services.recording = { message: '上次异常中断，已保存音频可恢复', error: true };
      await mixPcm(this.dir(id)); await exportTracks(this.dir(id)); await this.save(m);
    }
    let interrupted = false;
    for (const key of ['speakers', 'summary', 'processing']) if (m.services[key]?.message?.startsWith('正在')) { m.services[key] = { message: '上次处理未完成，可手动重试', error: true }; interrupted = true; }
    if (interrupted) await this.save(m);
    this.cache.set(id, m);
    if (m.asrProgress) this.ensureRecovery(m);
    return m;
  }
  async begin(options) {
    if (this.active && ['recording', 'paused', 'stopping'].includes(this.active.state)) throw new Error('请先结束当前会议');
    if (!this.credentials().asr?.apiKey) throw new Error('请先在设置中配置 Fun-ASR Key');
    const id = randomUUID(); await fsp.mkdir(this.dir(id));
    this.active = { id, title: String(options.title || '新会议').slice(0, 200), createdAt: new Date().toISOString(), diarizationSource: options.sources.includes(options.diarizationSource) ? options.diarizationSource : options.sources.includes('system') ? 'system' : 'microphone', state: 'recording', durationMs: 0, revision: 0, segments: [], speakers: SPEAKERS_ENABLED ? {} : { 'speaker-1': '发言人' }, speakerMode: 'cloud-after-meeting', cloudPostEnabled: !!this.credentials().postAsr?.enabled, turns: [], nextSpeaker: 1, gaps: [], asrProgress: {}, summaries: [], summary: null, speakerCount: Math.max(0, Math.min(20, Number(options.speakerCount) || 0)), sources: options.sources, services: { recording: { message: '等待音频输入' }, asr: { message: '等待音频输入' }, speakers: { message: '录音结束后由 Fun-ASR 区分说话人' }, summary: { message: '等待确认转写' } } };
    this.cache.set(id, this.active); this.store = new AudioStore(this.dir(id)); this.frames = Promise.resolve();
    if (!SPEAKERS_ENABLED) delete this.active.services.speakers;
    await this.save(this.active); this.notify();
    // Speaker processing runs only after recording; no local inference timer.
    this.summaryTimer = setInterval(() => { if (this.active?.state === 'recording' && this.active.summary?.revision !== this.active.revision && this.active.summaryAttemptRevision !== this.active.revision) void this.summarize(this.active.id, 'live').catch(() => {}); }, 120000);
    return this.active;
  }
  frame(id, source, array, startSample) {
    if (this.active?.id !== id || this.active.state !== 'recording') return Promise.reject(new Error('会议不在录音状态'));
    if (!this.active.sources.includes(source) || !['microphone', 'system'].includes(source)) return Promise.reject(new Error('无效音轨'));
    if (!(array instanceof ArrayBuffer) || array.byteLength > 12800 || array.byteLength % 4 || !Number.isFinite(startSample) || startSample < 0 || startSample > 16000 * 86400) return Promise.reject(new Error('无效音频帧'));
    if (++this.pendingFrames > 100) { this.pendingFrames--; return Promise.reject(new Error('音频处理积压，请停止录制')); }
    const m = this.active; const pcm = f32ToPcm16(new Float32Array(array));
    const operation = this.frames.then(async () => {
      const offsetMs = await this.store.append(source, pcm, startSample);
      m.durationMs = Math.max(m.durationMs, offsetMs + pcm.length / 32);
      m.services.recording = { message: '音频已持续写入本地' };
      this.ensureRecovery(m);
      if (!this.lastSaveAt || Date.now() - this.lastSaveAt > 1000) { this.lastSaveAt = Date.now(); await this.save(m); this.notify(m); }
    }).catch(error => { this.status('recording', error.message, true, m); throw error; }).finally(() => { this.pendingFrames--; });
    this.frames = operation.catch(() => {}); return operation;
  }
  ensureRecovery(m) {
    if (this.shuttingDown || this.deleted.has(m.id) || !m.asrProgress) return;
    for (const source of m.sources || []) {
      if (!['microphone', 'system'].includes(source)) continue;
      const key = `${m.id}:${source}`;
      if (!this.recoveries.has(key)) {
        const recovery = new DiskAsr({ meeting: m, dir: this.dir(m.id), source,
          config: () => this.credentials().asr,
          save: () => this.save(m),
          log: (event, data) => this.log(event, { meetingId: m.id, source, ...data }),
          status: (message, error) => {
            m.asrProgress[source].status = { message, error: !!error };
            if (error) this.emit('clear-partials', { meetingId: m.id, source });
            const states = Object.entries(m.asrProgress).filter(([, p]) => p.status);
            this.status('asr', states.map(([s, p]) => `${s === 'microphone' ? '麦克风' : '系统音'}：${p.status.message}`).join('；'), states.some(([, p]) => p.status.error), m);
          },
          sentence: segment => {
            if (this.deleted.has(m.id)) return;
            if (!segment.final) { this.emit('partial', { meetingId: m.id, ...segment }); return; }
            const applicableTurns = !m.diarizationSource || source === m.diarizationSource ? m.turns : [];
            segment.speakerId = SPEAKERS_ENABLED ? speakerTools.assignSpeaker(segment, applicableTurns) : 'speaker-1';
            segment.speakerSpans = SPEAKERS_ENABLED ? speakerTools.alignWords(segment, applicableTurns) : [];
            const i = m.segments.findIndex(s => s.id === segment.id);
            if (i < 0) m.segments.push(segment);
            else m.segments[i] = { ...segment, manualSpeaker: m.segments[i].manualSpeaker };
            m.segments.sort((a, b) => a.startMs - b.startMs); m.revision++;
            if (m.summary) m.summary.stale = true;
            this.notify(m);
          }
        });
        this.recoveries.set(key, recovery);
        this.runRecovery(recovery);
      }
    }
  }
  async recoverAll() {
    if (this.shuttingDown) return;
    for (const m of this.cache.values()) if ((m.cloudPostEnabled || m.fileAsr) && ['completed', 'interrupted'].includes(m.state)) await this.checkRecovered(m);
    for (const r of this.recoveries.values()) {
      if (this.deleted.has(r.meeting.id) || r.flush || r.cancelled || r.task) continue;
      this.runRecovery(r);
    }
  }
  runRecovery(r) {
    void r.run().then(async () => {
      await this.checkRecovered(r.meeting);
      if (!this.shuttingDown && !r.flush && !r.cancelled && !r.progress.lastError && r.progress.cursor < await r.size()) this.runRecovery(r);
    }).catch(error => this.status('asr', error.message, true, r.meeting));
  }
  async checkRecovered(m) {
    if (this.shuttingDown || this.deleted.has(m.id) || !['completed', 'interrupted'].includes(m.state) || m.recoveryFinalRevision === m.revision) return;
    this.finalizing ||= new Set();
    if (this.finalizing.has(m.id)) return;
    this.finalizing.add(m.id);
    try {
      const workers = [...this.recoveries.values()].filter(r => r.meeting === m);
      const drained = (await Promise.all(workers.map(async r => !r.task && r.progress.cursor >= await r.size()))).every(Boolean);
      if (!drained) return;
      if (await this.finishMeeting(m) === false) return;
      m.recoveryFinalRevision = m.revision;
      await this.save(m);
    } finally { this.finalizing.delete(m.id); }
  }
  async finishMeeting(m) {
    if (this.shuttingDown || this.deleted.has(m.id)) return;
    const cfg = this.credentials();
    if (cfg.postAsr?.enabled && (m.cloudPostEnabled || m.fileAsr)) {
      const state = await this.processFileAsr(m);
      if (state !== 'done') return false;
    } else this.status('speakers', '会后云端分人未启用，实时转写已保留', false, m);
    if (this.summaryTask) await this.summaryTask;
    if (!this.shuttingDown) await this.summarize(m.id, 'final');
    return true;
  }
  async closeStreams() {
    await this.frames;
    const workers = [...this.recoveries.values()].filter(r => r.meeting === this.active);
    workers.forEach(r => { r.flush = true; });
    await Promise.all(workers.map(r => r.task));
    workers.forEach(r => { r.flush = false; });
    this.emit('clear-partials');
  }
  async pause() { const m = this.active; if (m?.state !== 'recording') throw new Error('当前未录音'); await this.closeStreams(); m.state = 'paused'; await this.save(m); this.notify(); return m; }
  async resume() { const m = this.active; if (m?.state !== 'paused') throw new Error('当前未暂停'); m.state = 'recording'; await this.save(m); this.notify(); return m; }
  async stop() {
    const m = this.active; if (!m || !['recording', 'paused'].includes(m.state)) throw new Error('当前没有进行中的会议');
    m.state = 'stopping'; this.notify(); clearInterval(this.summaryTimer);
    await this.closeStreams(); await this.store.close(); m.state = 'completed'; m.endedAt = new Date().toISOString(); m.services.recording = { message: '混合及独立音轨已保存' }; if (!m.services.asr?.error) m.services.asr = { message: '录音已结束，正在检查待补转写音频' }; await this.save(m); this.notify();
    // Final speaker correction and summary wait until every local audio queue drains.
    if (!this.shuttingDown) this.finalTask = this.recoverAll().catch(error => this.status('processing', error.message, true, m));
    return m;
  }
  processFileAsr(m) {
    if (this.deleted.has(m.id)) return Promise.resolve('deleted');
    if (this.fileTasks.has(m.id)) return this.fileTasks.get(m.id);
    const task = this.processFileAsrImpl(m).finally(() => this.fileTasks.delete(m.id));
    this.fileTasks.set(m.id, task); return task;
  }
  async processFileAsrImpl(m) {
    if (this.fileJobs.has(m.id)) return 'pending';
    this.fileJobs.add(m.id);
    try {
      const cfg = this.credentials();
      const previousState = m.fileAsr?.state;
      const state = await this.fileAsr.step(m, this.dir(m.id), { ...cfg.postAsr, apiKey: cfg.asr?.apiKey }, () => this.save(m), this.signal(m.id));
      if (previousState !== m.fileAsr?.state) this.log('file_asr.state', { meetingId: m.id, state: m.fileAsr?.state, taskId: m.fileAsr?.taskId, requestId: m.fileAsr?.requestId });
      this.status('speakers', state === 'done' ? `会后云端分人完成：${Object.keys(m.speakers).length} 人` : ['failed', 'uncertain'].includes(state) ? m.fileAsr.error : '正在上传或等待 Fun-ASR 会后分人', ['failed', 'uncertain'].includes(state), m);
      await this.save(m); return state;
    } catch (error) {
      if (this.deleted.has(m.id)) return 'deleted';
      const j = m.fileAsr ||= { state: 'new', attempts: 0 };
      j.attempts = (j.attempts || 0) + 1; j.nextAt = Date.now() + Math.min(60000, 3000 * 2 ** Math.min(j.attempts, 5));
      if (error.permanent || j.attempts >= 8) j.state = 'failed';
      j.error ||= error.message;
      this.log('file_asr.error', { meetingId: m.id, taskId: j.taskId, state: j.state, error }, 'error');
      this.status('speakers', `${j.error}；实时记录已保留`, true, m); await this.save(m); return j.state;
    } finally { this.fileJobs.delete(m.id); }
  }
  async diarize(m) {
    if (!['completed', 'interrupted'].includes(m.state)) throw new Error('录音结束后才能进行云端分人');
    if (!this.credentials().postAsr?.enabled) throw new Error('请先在设置中启用会后云端分人');
    if (m.fileAsr?.state === 'uncertain') throw new Error(m.fileAsr.error);
    if (m.fileAsr?.state === 'failed') { if (!m.fileAsr.taskId) throw new Error('任务提交失败，请检查配置和日志；未自动重复提交'); m.fileAsr.state = 'pending'; m.fileAsr.attempts = 0; m.fileAsr.nextAt = 0; }
    m.cloudPostEnabled = true;
    delete m.recoveryFinalRevision;
    await this.checkRecovered(m); return m;
  }
  summarize(id, kind = 'live') {
    if (this.deleted.has(id)) return Promise.resolve();
    if (this.summaryTask) return this.summaryTask;
    const task = (async () => {
      const m = await this.read(id); if (!m.segments.length) { this.status('summary', '没有确认转写，未生成纪要', false, m); await this.save(m); return m; }
      if (kind === 'final' && m.asrProgress) {
        const pending = await Promise.all([...this.recoveries.values()].filter(r => r.meeting === m).map(async r => r.progress.cursor < await r.size()));
        if (pending.some(Boolean)) { this.status('summary', '等待音频补转写完成后自动生成完整纪要', false, m); await this.save(m); return m; }
      }
      if (kind === 'final' && (m.cloudPostEnabled || m.fileAsr) && this.credentials().postAsr?.enabled && m.fileAsr?.state !== 'done') { this.status('summary', '等待会后分人完成，已有总结保留', false, m); return m; }
      const revision = m.revision; m.summaryAttemptRevision = revision; this.status('summary', kind === 'final' ? '正在生成完整纪要' : '正在更新跟随总结', false, m);
      try {
        const result = await summarize(this.credentials().llm, JSON.parse(JSON.stringify(m)), kind, (event, data) => { this.log(event, { meetingId: m.id, kind, revision, ...data }); if (event === 'summary.retry') this.status('summary', `正在自动重试总结（${data.attempt}/${data.maxAttempts}）`, false, m); }, this.signal(id));
        if (this.deleted.has(id)) return;
        const summary = { ...result, kind, revision, createdAt: new Date().toISOString(), stale: revision !== m.revision };
        m.summary = summary; m.summaries.push(summary);
        this.status('summary', summary.stale ? '内容有更新，可刷新总结' : kind === 'final' ? '完整纪要已生成' : '跟随总结已更新', false, m);
      } catch (error) { if (this.deleted.has(id)) return; this.log('summary.error', { meetingId: m.id, error }, 'error'); this.status('summary', error.message, true, m); }
      await this.save(m); this.notify(m); return m;
    })().finally(() => { if (this.summaryTask === task) this.summaryTask = null; });
    this.summaryTask = task; this.summaryMeetingId = id; return task;
  }
  async renameMeeting(id, title) {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) throw new Error('标题需为 1–200 个字符');
    const m = await this.read(id); m.title = title.trim(); await this.save(m); this.notify(m); return m;
  }
  deleteMeeting(id) {
    this.dir(id); // Validate before any filesystem action.
    if (this.deletions.has(id)) return this.deletions.get(id);
    const task = this.deleteMeetingImpl(id).finally(() => this.deletions.delete(id));
    this.deletions.set(id, task); return task;
  }
  async deleteMeetingImpl(id) {
    const dir = this.dir(id);
    const stat = await fsp.lstat(dir).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (!stat) return true;
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('无效会议目录');
    const root = await fsp.realpath(this.root), target = await fsp.realpath(dir);
    if (path.dirname(target) !== root) throw new Error('会议目录超出数据范围');
    // Persist intent before cancellation: a restart must never resume deleted work.
    await fsp.writeFile(path.join(dir, '.deleted'), 'deleted');
    this.deleted.add(id); this.controllers.get(id)?.abort();
    const active = this.active?.id === id;
    if (active) { this.active.state = 'deleting'; clearInterval(this.summaryTimer); }
    const workers = [...this.recoveries.entries()].filter(([, r]) => r.meeting.id === id);
    await Promise.allSettled(workers.map(([, r]) => r.stop()));
    await Promise.allSettled([this.fileTasks.get(id), this.summaryMeetingId === id ? this.summaryTask : null]);
    if (active) {
      await this.frames;
      await this.store?.queue;
      for (const h of Object.values(this.store?.handles || {})) await h.close();
      if (this.store) this.store.handles = {};
    }
    await this.saves.get(id)?.catch(() => {});
    // The validated direct child is removed only after writers and readers settle.
    await fsp.rm(target, { recursive: true, force: true });
    for (const [key] of workers) this.recoveries.delete(key);
    this.cache.delete(id); this.saves.delete(id); this.controllers.delete(id);
    if (active) { this.active = null; this.store = null; }
    this.emit('deleted', { id }); return true;
  }
  async rename(id, speakerId, name) { const m = await this.read(id); if (!m.speakers[speakerId]) throw new Error('无效人物'); m.speakers[speakerId] = String(name).trim().slice(0, 60) || speakerId; m.revision++; if (m.summary) m.summary.stale = true; await this.save(m); this.notify(m); return m; }
  async correct(id, segmentId, speakerId) { const m = await this.read(id); const s = m.segments.find(x => x.id === segmentId); if (!s || (speakerId && !m.speakers[speakerId])) throw new Error('无效片段或人物'); s.manualSpeaker = speakerId || null; s.speakerId = speakerId || null; s.speakerSpans = []; m.revision++; if (m.summary) m.summary.stale = true; await this.save(m); this.notify(m); return m; }
  async shutdown() { this.shuttingDown = true; clearInterval(this.recoveryTimer); await Promise.all([...this.recoveries.values()].map(r => r.stop())); clearInterval(this.summaryTimer); if (this.active && ['recording', 'paused'].includes(this.active.state)) await this.stop(); await Promise.all([...this.saves.values()].map(p => p.catch(() => {}))); }
}
module.exports = { MeetingEngine };
