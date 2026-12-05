// Adapted from MeetingCopilot src/public/pcm-worklet.js (Apache-2.0).
// Adds explicit downmixing, sample offsets and lossless final-frame flush.
class PcmWorklet extends AudioWorkletProcessor {
  constructor() {
    super(); this.buf = new Float32Array(1600); this.n = 0; this.samples = 0; this.stopped = false;
    this.port.onmessage = event => { if (event.data === 'flush') { this.stopped = true; if (this.n) this.send(this.buf.slice(0, this.n)); this.port.postMessage({ flushed: true }); } };
  }
  send(frame) { const count = frame.length; this.port.postMessage({ pcm: frame.buffer, startSample: this.samples }, [frame.buffer]); this.samples += count; }
  process(inputs) {
    const channels = inputs[0]; if (this.stopped || !channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let sample = 0; for (const channel of channels) sample += channel[i] || 0;
      this.buf[this.n++] = sample / channels.length;
      if (this.n === this.buf.length) { this.send(this.buf); this.buf = new Float32Array(1600); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('pcm-worklet', PcmWorklet);
