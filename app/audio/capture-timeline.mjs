// Each acquisition starts at the end of saved audio, excluding paused time and
// device reopening latency. A shared anchor preserves inter-track start offsets.
export class CaptureTimeline {
  constructor(durationMs = 0) {
    if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error('Invalid audio duration');
    this.baseSample = Math.round(durationMs * 16);
    this.anchor = null;
  }
  offset(now) {
    if (!Number.isFinite(now)) throw new Error('Invalid capture clock');
    this.anchor ??= now;
    return this.baseSample + Math.max(0, Math.round((now - this.anchor) * 16));
  }
}
