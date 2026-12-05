// Playback uses confirmed timestamps only. Intervals are half-open so adjacent
// sentences do not both remain highlighted at a shared boundary.
export function activeAt(item, ms, track = 'mixed') {
  return Number.isFinite(ms) && Number.isFinite(item.startMs) && Number.isFinite(item.endMs)
    && item.startMs <= ms && ms < item.endMs
    && (track === 'mixed' || item.source === track);
}
export class ReplayFollower {
  constructor({ audio, container, button, track, enabled, visible }) {
    Object.assign(this, { audio, container, button, track, enabled, visible });
    this.follow = true; this.lastTarget = null; this.rows = [];
    this.update = () => this.sync();
    for (const event of ['timeupdate', 'seeking', 'seeked', 'loadedmetadata', 'play', 'pause', 'ended', 'emptied']) audio.addEventListener(event, this.update);
    button.addEventListener('click', () => this.setFollow(!this.follow));
    for (const event of ['wheel', 'touchmove', 'pointerdown']) container.addEventListener(event, () => this.setFollow(false), { passive: true });
    container.addEventListener('keydown', event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) this.setFollow(false); });
    this.paintButton();
  }
  paintButton() {
    this.button.textContent = this.follow ? '自动跟随：开' : '自动跟随：关';
    this.button.setAttribute('aria-pressed', String(this.follow));
  }
  setFollow(value) {
    this.follow = value; this.lastTarget = null; this.paintButton();
    if (value) this.sync(true);
  }
  reset() { this.lastTarget = null; this.follow = true; this.paintButton(); }
  refresh() { this.rows = [...this.container.querySelectorAll('[data-replay-start]')]; this.lastTarget = null; this.sync(); }
  sync(force = false) {
    const ms = this.audio.currentTime * 1000;
    const enabled = this.enabled();
    let target = null;
    for (const row of this.rows) {
      const active = enabled && activeAt({ startMs: Number(row.dataset.replayStart), endMs: Number(row.dataset.replayEnd), source: row.dataset.replaySource }, ms, this.track());
      row.classList.toggle('playing-segment', active);
      if (active) { row.setAttribute('aria-current', 'true'); target ||= row; }
      else row.removeAttribute('aria-current');
    }
    // Pause preserves the selection; gaps clear it. Never scroll the entire
    // document, hidden report views, or filtered-out rows.
    if (target && this.follow && this.visible() && (force || target !== this.lastTarget)) {
      const rect = target.getBoundingClientRect(), box = this.container.getBoundingClientRect();
      if (force || rect.top < box.top || rect.bottom > box.bottom) this.container.scrollTo({ top: Math.max(0, this.container.scrollTop + rect.top - box.top - (box.height - rect.height) / 2), behavior: 'auto' });
    }
    this.lastTarget = target;
  }
}
