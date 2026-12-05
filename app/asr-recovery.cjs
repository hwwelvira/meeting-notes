const fs = require('node:fs/promises');
const path = require('node:path');
const { FunAsrSession } = require('./asr.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// The PCM file is the queue. Only confirmed sentences or task-finished advance
// the durable cursor; socket.send is deliberately not an acknowledgement.
class DiskAsr {
  constructor({ meeting, dir, source, config, save, sentence, status, Session = FunAsrSession, pace = 100, log = () => {} }) {
    Object.assign(this, { meeting, dir, source, config, save, sentence, status, Session, pace, log });
    meeting.asrProgress ||= {};
    this.progress = meeting.asrProgress[source] ||= { cursor: 0 };
    this.flush = false; this.cancelled = false;
  }
  async size() {
    try { return (await fs.stat(path.join(this.dir, `${this.source}.pcm`))).size; }
    catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
  }
  run() {
    if (this.task) return this.task;
    this.task = this.pass().finally(() => { this.session = null; this.task = null; });
    return this.task;
  }
  async pass() {
    const initialSize = await this.size();
    if (this.cancelled || initialSize <= this.progress.cursor) return;
    const base = this.progress.cursor;
    let sent = base;
    let lastStatusAt = 0;
    let checkpoint = Promise.resolve();
    const session = this.session = new this.Session(this.config(), result => {
      const segment = { ...result, source: this.source,
        startMs: base / 32 + result.startMs, endMs: base / 32 + result.endMs,
        words: (result.words || []).map(w => ({ ...w, begin_time: base / 32 + (w.begin_time || 0), end_time: base / 32 + (w.end_time || 0) })) };
      if (result.final) {
        const end = Math.min(sent, Math.round(segment.endMs * 16) * 2);
        // A server may repeat an already acknowledged final sentence.
        if (end <= this.progress.cursor) return;
        this.sentence(segment);
        this.progress.cursor = end;
        checkpoint = checkpoint.then(() => this.save());
        checkpoint.catch(() => {});
      } else this.sentence(segment);
    }, (message, error) => {
      if (error) this.progress.lastError = message;
      this.status(error ? `${message}；本地录音将自动补转写` : '已连接，正在读取本地录音队列', error);
    });
    this.log('asr.session_start', { taskId: session.id, fromMs: base / 32, queuedMs: (initialSize - base) / 32 });
    let file;
    try {
      await session.ready;
      file = await fs.open(path.join(this.dir, `${this.source}.pcm`), 'r');
      // Pace at the original audio rate: no provider-specific accelerated-send
      // assumption. New audio stays on disk while the backlog is replayed.
      while (!this.cancelled && !this.flush && !session.finished) {
        const size = await this.size();
        const length = Math.min(3200, size - sent);
        if (length > 0) {
          const pcm = Buffer.alloc(length - length % 2);
          const { bytesRead } = await file.read(pcm, 0, pcm.length, sent);
          if (bytesRead !== pcm.length) throw new Error('本地录音读取不完整');
          session.push(pcm); sent += bytesRead;
          this.progress.pendingMs = Math.max(0, (size - this.progress.cursor) / 32);
          if (Date.now() - lastStatusAt > 1000) {
            lastStatusAt = Date.now();
            const backlog = Math.max(0, size - sent) / 32;
            this.status(backlog > 1000 ? `正在自动补转写，排队约 ${Math.ceil(backlog / 1000)} 秒音频` : '实时转写中', false);
          }
          await delay(this.pace * bytesRead / 3200);
        } else if (this.meeting.state !== 'recording') break;
        else await delay(this.pace);
        // Bounded tasks checkpoint silence as well as speech.
        if (sent - base >= 1920000) break;
      }
      const ok = await session.close();
      await checkpoint;
      this.log('asr.session_end', { taskId: session.id, ok, sentMs: (sent - base) / 32, confirmedMs: this.progress.cursor / 32 });
      if (ok && !this.cancelled) {
        this.progress.cursor = sent; delete this.progress.lastError;
        this.progress.pendingMs = Math.max(0, (await this.size() - sent) / 32);
        await this.save();
        this.status(this.progress.pendingMs ? `正在自动补转写，剩余约 ${Math.ceil(this.progress.pendingMs / 1000)} 秒音频` : '已转写到最新录音', false);
      } else if (!this.cancelled) throw new Error(this.progress.lastError || '转写连接中断');
    } catch (error) {
      this.log('asr.session_error', { taskId: session.id, error, confirmedMs: this.progress.cursor / 32 });
      if (!session.finished) session.fail('ASR 补转写中断');
      await checkpoint;
      this.progress.pendingMs = Math.max(0, (await this.size() - this.progress.cursor) / 32);
      this.progress.lastError = error.message;
      await this.save();
      if (!this.cancelled) this.status(`等待重连，约 ${Math.ceil(this.progress.pendingMs / 1000)} 秒音频待补转写`, true);
    } finally { await file?.close(); }
  }
  async stop() { this.cancelled = true; this.session?.fail('应用关闭，补转写进度已保存'); await this.task; }
}
module.exports = { DiskAsr };
