function overlap(a, b) { return Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs)); }
// Preserve labels across repeated full-history clustering by maximum shared duration.
function stabilize(turns, previous = [], nextId = 1) {
  const clusters = [...new Set(turns.map(t => t.cluster))]; const scores = [];
  for (const c of clusters) {
    const totals = {};
    for (const t of turns.filter(t => t.cluster === c)) for (const p of previous) totals[p.speakerId] = (totals[p.speakerId] || 0) + overlap(t, p);
    for (const [id, score] of Object.entries(totals)) if (score > 0) scores.push({ c, id, score });
  }
  scores.sort((a, b) => b.score - a.score);
  const mapping = new Map(), used = new Set();
  for (const s of scores) if (!mapping.has(s.c) && !used.has(s.id)) { mapping.set(s.c, s.id); used.add(s.id); }
  for (const c of clusters) if (!mapping.has(c)) mapping.set(c, `speaker-${nextId++}`);
  return { turns: turns.map(t => ({ startMs: t.startMs, endMs: t.endMs, speakerId: mapping.get(t.cluster) })), nextId };
}
function assignSpeaker(segment, turns) {
  if (Object.hasOwn(segment, 'manualSpeaker') && segment.manualSpeaker !== undefined) return segment.manualSpeaker;
  const scores = {};
  for (const t of turns) scores[t.speakerId] = (scores[t.speakerId] || 0) + overlap(segment, t);
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] < Math.max(120, (segment.endMs - segment.startMs) * .25)) return null;
  if (ranked[1] && ranked[1][1] > ranked[0][1] * .65) return null;
  return ranked[0][0];
}
function alignWords(segment, turns) {
  if (Object.hasOwn(segment, 'manualSpeaker') && segment.manualSpeaker !== undefined) return [];
  const spans = [];
  for (const word of segment.words || []) {
    if (!Number.isFinite(word.begin_time) || !Number.isFinite(word.end_time) || word.end_time <= word.begin_time) continue;
    const range = { startMs: word.begin_time, endMs: word.end_time }; const scores = {};
    for (const turn of turns) scores[turn.speakerId] = (scores[turn.speakerId] || 0) + overlap(range, turn);
    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    const id = ranked[0] && ranked[0][1] >= (range.endMs - range.startMs) * .35 && (!ranked[1] || ranked[1][1] < ranked[0][1] * .65) ? ranked[0][0] : null;
    const text = (word.text || '') + (word.punctuation || '');
    if (spans.length && spans.at(-1).speakerId === id) { spans.at(-1).text += text; spans.at(-1).endMs = range.endMs; }
    else spans.push({ ...range, speakerId: id, text });
  }
  return new Set(spans.filter(s => s.speakerId).map(s => s.speakerId)).size > 1 ? spans : [];
}
module.exports = { stabilize, assignSpeaker, alignWords, overlap };
