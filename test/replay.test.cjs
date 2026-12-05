const test = require('node:test');
const assert = require('node:assert/strict');
class Element {
  constructor(dataset = {}, top = 0) { this.dataset = dataset; this.top = top; this.attrs = {}; this.handlers = {}; this.classes = new Set(); this.scrollTop = 0; this.scrolls = []; this.classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) }; }
  addEventListener(name, fn) { (this.handlers[name] ||= []).push(fn); }
  fire(name, event = {}) { for (const fn of this.handlers[name] || []) fn(event); }
  setAttribute(name, value) { this.attrs[name] = value; }
  removeAttribute(name) { delete this.attrs[name]; }
  getBoundingClientRect() { return { top: this.top, bottom: this.top + 80, height: 80 }; }
  querySelectorAll() { return this.rows || []; }
  scrollTo(args) { this.scrolls.push(args); this.scrollTop = args.top; }
}
const row = (start, end, source, top = 0) => new Element({ replayStart: String(start), replayEnd: String(end), replaySource: source }, top);
test('playback boundaries, silence and source selection use actual confirmed intervals', async () => {
  const { activeAt } = await import('../app/replay.mjs');
  const item = { startMs: 1000, endMs: 2000, source: 'system' };
  assert.equal(activeAt(item, 999), false); assert.equal(activeAt(item, 1000), true);
  assert.equal(activeAt(item, 2000), false); assert.equal(activeAt(item, 1500, 'microphone'), false);
  assert.equal(activeAt(item, 1500, 'mixed'), true); assert.equal(activeAt({ ...item, endMs: NaN }, 1500), false);
});
test('time updates highlight overlaps; seek, pause and filtering stay synchronized without DOM replacement', async () => {
  const { ReplayFollower } = await import('../app/replay.mjs');
  const audio = new Element(), container = new Element(), button = new Element();
  const a = row(0, 1000, 'microphone'), b = row(500, 1500, 'system', 400);
  container.rows = [a, b]; audio.currentTime = .75; let track = 'mixed';
  const replay = new ReplayFollower({ audio, container, button, track: () => track, enabled: () => true, visible: () => true });
  replay.refresh(); assert.equal(a.attrs['aria-current'], 'true'); assert.equal(b.attrs['aria-current'], 'true');
  track = 'system'; audio.fire('timeupdate'); assert.equal(a.attrs['aria-current'], undefined); assert.equal(b.attrs['aria-current'], 'true');
  const scrolled = container.scrolls.length; audio.fire('pause'); assert.equal(container.scrolls.length, scrolled);
  audio.currentTime = 2; audio.fire('seeked'); assert.equal(b.attrs['aria-current'], undefined);
  audio.currentTime = .7; container.rows = [a]; replay.refresh(); assert.equal(a.attrs['aria-current'], undefined);
  track = 'mixed'; container.rows = [a, b]; replay.refresh(); assert.ok(b.classes.has('playing-segment'));
});
test('manual browsing disables only scrolling; resuming follow recenters; hidden views do not scroll', async () => {
  const { ReplayFollower } = await import('../app/replay.mjs');
  const audio = new Element(), container = new Element(), button = new Element();
  const a = row(0, 1000, 'system', 200), b = row(1000, 2000, 'system', 800);
  container.rows = [a, b]; audio.currentTime = .5; let visible = true;
  const replay = new ReplayFollower({ audio, container, button, track: () => 'mixed', enabled: () => true, visible: () => visible });
  replay.refresh(); const first = container.scrolls.length;
  container.fire('wheel'); audio.currentTime = 1.5; audio.fire('timeupdate');
  assert.equal(container.scrolls.length, first); assert.ok(b.classes.has('playing-segment')); assert.equal(button.attrs['aria-pressed'], 'false');
  button.fire('click'); assert.equal(container.scrolls.length, first + 1);
  visible = false; audio.currentTime = .5; audio.fire('seeking'); assert.equal(container.scrolls.length, first + 1);
  replay.reset(); assert.equal(button.attrs['aria-pressed'], 'true');
});
