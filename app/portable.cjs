// v1: magic + uint32LE JSON length + UTF-8 manifest + PCM WAV + SHA-256.
// No archive paths, executable content, service state or original meeting IDs.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const magic = Buffer.from('MNOTE001');
const limit = 16 * 1024 * 1024;
function check(ok) { if (!ok) throw Error('会议包格式错误、已损坏或超出大小限制'); }
function str(x, n = 100000) { check(typeof x === 'string' && x.length <= n); return x; }
function list(x, n = 50000) { check(Array.isArray(x) && x.length <= n); return x; }
function stamp(x) { check(Number.isFinite(x) && x >= 0 && x <= 140000000); return x; }
function date(x) { return new Date(str(x, 64)).toISOString(); }
function people(x) {
  return Object.fromEntries(list(Object.entries(x || {}), 1000).map(([id, name]) => {
    check(/^[a-zA-Z0-9_-]{1,100}$/.test(id) && !(id in Object.prototype));
    return [id, str(name, 200)];
  }));
}
function speech(s) {
  return { text: str(s.text), startMs: stamp(s.startMs), endMs: stamp(s.endMs),
    speakerId: s.speakerId ? str(s.speakerId, 100) : null };
}
function segments(rows) {
  return list(rows).map(s => ({ ...speech(s), id: str(s.id, 200), final: true,
    source: ['microphone', 'system'].includes(s.source) ? s.source : 'mixed',
    speakerSpans: list(s.speakerSpans || [], 500).map(speech) }));
}
function minutes(s) {
  if (!s) return null;
  const items = rows => list(rows || [], 2000).map(i => ({
    text: str(i.text), owner: str(i.owner || ''), due: str(i.due || ''),
    evidence: list(i.evidence || [], 500).map(id => str(id, 200))
  }));
  return { kind: s.kind === 'final' ? 'final' : 'live', createdAt: date(s.createdAt),
    overview: str(s.overview), decisions: items(s.decisions), questions: items(s.questions),
    actions: items(s.actions), revision: 1 };
}
function manifest(m) {
  return { title: str(m.title, 500), createdAt: date(m.createdAt), speakers: people(m.speakers),
    realtimeSpeakers: people(m.realtimeSpeakers || m.speakers), segments: segments(m.segments),
    realtimeSegments: m.realtimeSegments ? segments(m.realtimeSegments) : null, summary: minutes(m.summary) };
}
async function read(file, size) {
  const buffer = Buffer.alloc(size);
  for (let pos = 0; pos < size;) {
    const { bytesRead } = await file.read(buffer, pos, size - pos);
    check(bytesRead); pos += bytesRead;
  }
  return buffer;
}
async function copyWav(input, output, size, hash) {
  check(size > 44 && size <= 0xffffffff && size % 2 === 0);
  const h = await read(input, 44);
  check(h.toString('latin1', 0, 4) === 'RIFF' && h.readUInt32LE(4) === size - 8 &&
    h.toString('latin1', 8, 16) === 'WAVEfmt ' && h.readUInt32LE(16) === 16 &&
    h.readUInt16LE(20) === 1 && h.readUInt16LE(22) === 1 && h.readUInt32LE(24) === 16000 &&
    h.readUInt32LE(28) === 32000 && h.readUInt16LE(32) === 2 && h.readUInt16LE(34) === 16 &&
    h.toString('latin1', 36, 40) === 'data' && h.readUInt32LE(40) === size - 44);
  hash.update(h); await output.writeFile(h);
  for (let left = size - 44; left > 0;) {
    const chunk = await read(input, Math.min(left, 1024 * 1024));
    hash.update(chunk); await output.writeFile(chunk); left -= chunk.length;
  }
}
async function transfer(from, to, work) {
  const input = await fs.open(from, 'r');
  try {
    const output = await fs.open(to, 'wx');
    try { await work(input, output, (await input.stat()).size); }
    finally { await output.close(); }
  } finally { await input.close(); }
}
async function pack(m, dir, target) {
  check(['completed', 'interrupted'].includes(m.state));
  const finals = [...(m.summaries || [])].reverse().filter(s => s.kind === 'final');
  const summary = finals.find(s => s.overview?.startsWith('【考试速览】')) || finals[0] || m.summary;
  const clean = manifest({ ...m, summary });
  const ids = new Map(clean.segments.map((s, i) => [s.id, 's' + i]));
  clean.segments.forEach(s => { s.id = ids.get(s.id); });
  clean.realtimeSegments?.forEach((s, i) => { s.id = 'r' + i; });
  if (clean.summary) for (const key of ['decisions', 'questions', 'actions']) {
    for (const item of clean.summary[key]) item.evidence = item.evidence.map(id => ids.get(id)).filter(Boolean);
  }
  const data = Buffer.from(JSON.stringify(clean));
  check(data.length <= limit);
  const head = Buffer.alloc(12); magic.copy(head); head.writeUInt32LE(data.length, 8);
  const tmp = target + '.' + randomUUID() + '.tmp';
  try {
    await transfer(path.join(dir, 'mixed.wav'), tmp, async (input, output, size) => {
      const hash = createHash('sha256').update(head).update(data);
      await output.writeFile(head); await output.writeFile(data);
      await copyWav(input, output, size, hash);
      await output.writeFile(hash.digest());
    });
    await fs.rename(tmp, target);
  } finally { await fs.rm(tmp, { force: true }); }
}
async function unpack(file, root) {
  const id = randomUUID();
  const dir = await fs.mkdtemp(path.join(root, '.import-'));
  try {
    let meeting;
    await transfer(file, path.join(dir, 'mixed.wav'), async (input, output, size) => {
      const head = await read(input, 12), length = head.readUInt32LE(8);
      check(head.subarray(0, 8).equals(magic) && length <= limit && size > length + 88);
      const data = await read(input, length);
      const wavSize = size - length - 44;
      const hash = createHash('sha256').update(head).update(data);
      await copyWav(input, output, wavSize, hash);
      check(hash.digest().equals(await read(input, 32)));
      const m = manifest(JSON.parse(data.toString('utf8')));
      meeting = { ...m, id, imported: true, state: 'completed', durationMs: (wavSize - 44) / 32,
        summaries: m.summary ? [m.summary] : [], revision: 1, recoveryFinalRevision: 1,
        services: { asr: { message: '已导入 · 离线复盘' }, summary: { message: m.summary ? '已导入纪要' : '未附纪要' } },
        gaps: [], turns: [], sources: [], cloudPostEnabled: false };
    });
    await fs.writeFile(path.join(dir, 'meeting.json'), JSON.stringify(meeting));
    await fs.rename(dir, path.join(root, id));
    return meeting;
  } catch (error) { await fs.rm(dir, { recursive: true, force: true }); throw error; }
}
module.exports = { pack, unpack };
