// Adapted from MeetingCopilot PcmCapture/MicCapture/LoopbackCapture (Apache-2.0).
// Retains transactional acquisition and adds frame acknowledgement and tail flush.
export class Capture {
  constructor(source, deviceId, epoch, callback, onFailure) { this.source = source; this.deviceId = deviceId; this.epoch = epoch; this.callback = callback; this.onFailure = onFailure; this.queue = Promise.resolve(); this.pending = 0; this.closed = false; }
  async start() {
    try {
      this.stream = this.source === 'system' ? await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }) : await navigator.mediaDevices.getUserMedia({ audio: { ...(this.deviceId ? { deviceId: { exact: this.deviceId } } : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      for (const track of this.stream.getVideoTracks()) track.stop();
      if (!this.stream.getAudioTracks().length) throw new Error('没有可用音频轨');
      for (const track of this.stream.getAudioTracks()) track.onended = () => { if (!this.closed) this.onFailure(`${this.source === 'system' ? '系统音频' : '麦克风'}设备已断开`); };
      this.context = new AudioContext({ sampleRate: 16000 });
      if (this.context.sampleRate !== 16000) throw new Error('设备无法提供 16 kHz 音频');
      await this.context.audioWorklet.addModule('./audio/pcm-worklet.js');
      this.node = new AudioWorkletNode(this.context, 'pcm-worklet');
      const input = this.context.createMediaStreamSource(this.stream); const mute = this.context.createGain(); mute.gain.value = 0;
      this.offset = Math.round((performance.now() - this.epoch) * 16);
      this.node.port.onmessage = event => {
        if (event.data.flushed) { this.flushResolve?.(); return; }
        const { pcm, startSample } = event.data;
        if (++this.pending > 60) { this.onFailure('音频写盘积压，正在停止采集'); this.pending--; return; }
        this.queue = this.queue.then(() => this.callback(pcm, this.offset + startSample)).catch(error => this.onFailure(error.message)).finally(() => { this.pending--; });
      };
      input.connect(this.node); this.node.connect(mute); mute.connect(this.context.destination); await this.context.resume();
    } catch (error) {
      await this.stop();
      const label = this.source === 'system' ? '系统声音' : '麦克风';
      if (['NotAllowedError', 'PermissionDeniedError'].includes(error.name)) throw new Error(`${label}采集权限被拒绝。${this.source === 'system' ? '请重启软件加载最新权限设置后重试。' : '请检查 Windows 设置 → 隐私和安全性 → 麦克风，允许桌面应用访问。'}`);
      throw new Error(`${label}启动失败：${error.message}`);
    }
  }
  async stop() {
    if (this.closed) return this.queue; this.closed = true;
    let flushFailed = false;
    if (this.node && this.context?.state === 'running') {
      await new Promise(resolve => { const timer = setTimeout(() => { flushFailed = true; resolve(); }, 2500); this.flushResolve = () => { clearTimeout(timer); resolve(); }; this.node.port.postMessage('flush'); });
    }
    for (const track of this.stream?.getTracks() || []) track.stop();
    this.node?.disconnect(); this.node?.port.close(); await this.context?.close(); await this.queue;
    if (flushFailed) this.onFailure('设备收尾超时，最后不足 100 毫秒可能未保存');
  }
}
