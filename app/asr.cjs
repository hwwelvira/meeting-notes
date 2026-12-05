// Adapted from MeetingCopilot electron/asr/aliyunRealtimeEngine.ts (Apache-2.0).
// Changes: bounded startup queue, stable sentence IDs/word times, explicit errors,
// ready/finish lifecycle and unexpected-close handling. See third_party notices.
const WebSocket = require('ws');
const { randomUUID } = require('node:crypto');
function f32ToPcm16(pcm) {
  const out = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, Number.isFinite(pcm[i]) ? pcm[i] : 0));
    out.writeInt16LE(Math.round(s < 0 ? s * 32768 : s * 32767), i * 2);
  }
  return out;
}
class FunAsrSession {
  constructor(config, onSentence, onStatus) {
    this.id = randomUUID(); this.onSentence = onSentence; this.onStatus = onStatus;
    this.state = 'connecting'; this.pending = []; this.bytes = 0; this.finished = false;
    this.ready = new Promise((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject; });
    this.ready.catch(() => {});
    this.completion = new Promise(resolve => { this.finishResolve = resolve; });
    this.socket = new WebSocket(config.baseUrl, { headers: { Authorization: `Bearer ${config.apiKey}` }, handshakeTimeout: 10000 });
    this.socket.on('pong', () => { this.awaitingPong = false; });
    this.watchdog = setInterval(() => {
      if (this.finished || this.socket.readyState !== WebSocket.OPEN) return;
      if (this.awaitingPong) { this.fail('ASR 网络无响应'); return; }
      this.awaitingPong = true; this.socket.ping();
    }, 10000);
    this.watchdog.unref();
    this.timer = setTimeout(() => this.fail('ASR 启动超时'), 15000);
    this.socket.on('open', () => this.socket.send(JSON.stringify({
      header: { action: 'run-task', task_id: this.id, streaming: 'duplex' },
      payload: { task_group: 'audio', task: 'asr', function: 'recognition', model: 'fun-asr-realtime',
        parameters: { format: 'pcm', sample_rate: 16000, heartbeat: true }, input: {} }
    })));
    this.socket.on('message', (data, binary) => {
      if (binary || this.finished) return;
      let event; try { event = JSON.parse(data.toString()); } catch { return; }
      if (event.header?.task_id !== this.id) return;
      switch (event.header?.event) {
        case 'task-started':
          clearTimeout(this.timer); this.state = 'ready'; this.readyResolve();
          for (const frame of this.pending) this.socket.send(frame);
          this.pending = []; this.bytes = 0; this.onStatus('已连接'); break;
        case 'result-generated': {
          const s = event.payload?.output?.sentence;
          if (s && !s.heartbeat && s.text?.trim()) this.onSentence({ id: `${this.id}:${s.sentence_id ?? s.begin_time}`, text: s.text.trim(), startMs: s.begin_time || 0, endMs: s.end_time ?? s.begin_time ?? 0, final: !!s.sentence_end, words: s.words || [] });
          break;
        }
        case 'task-finished': this.finished = true; this.state = 'closed'; clearTimeout(this.timer); clearInterval(this.watchdog); this.finishResolve(true); this.socket.close(); break;
        case 'task-failed': this.fail(`ASR 任务失败（${String(event.header.error_code || 'unknown').replace(/[^\w.-]/g, '').slice(0, 60)}）`); break;
      }
    });
    this.socket.on('error', () => this.fail('ASR 网络或鉴权失败，请检查设置'));
    this.socket.on('close', () => { if (!this.finished) this.fail('ASR 连接提前关闭，录音仍已保存'); });
  }
  fail(message) {
    if (this.finished) return;
    this.finished = true; this.state = 'failed'; clearTimeout(this.timer); clearInterval(this.watchdog);
    this.readyReject(new Error(message)); this.finishResolve(false); this.pending = []; this.bytes = 0;
    this.socket.terminate(); this.onStatus(message, true);
  }
  push(pcm) {
    if (this.finished || this.state === 'closing') throw new Error('ASR 会话已结束');
    if (this.socket.bufferedAmount > 320000) { this.fail('ASR 网络积压超过 10 秒'); throw new Error('ASR 网络积压'); }
    if (this.state === 'ready') this.socket.send(pcm);
    else {
      this.bytes += pcm.length;
      if (this.bytes > 480000) { this.fail('ASR 启动缓冲已满'); throw new Error('ASR 启动超时'); }
      this.pending.push(pcm);
    }
  }
  async close() {
    if (this.finished) return this.completion;
    try { await this.ready; } catch { return false; }
    if (this.finished) return this.completion;
    this.state = 'closing';
    this.socket.send(JSON.stringify({ header: { action: 'finish-task', task_id: this.id, streaming: 'duplex' }, payload: { input: {} } }));
    this.timer = setTimeout(() => this.fail('ASR 收尾超时，可从录音重新转写'), 15000);
    return this.completion;
  }
}
module.exports = { FunAsrSession, f32ToPcm16 };
