const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
function wavHeader(bytes) {
  if (bytes > 0xffffffff - 36) throw new Error('WAV exceeds RIFF size limit');
  const b = Buffer.alloc(44); b.write('RIFF'); b.writeUInt32LE(bytes + 36, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(bytes, 40); return b;
}
class AudioStore {
  constructor(dir) { this.dir = dir; this.handles = {}; this.lengths = {}; this.queue = Promise.resolve(); this.pending = 0; }
  append(source, pcm, startSample) {
    this.pending++;
    if (this.pending > 100) { this.pending--; return Promise.reject(new Error('写盘积压超过 5 秒，已停止接收，请结束录音')); }
    const operation = this.queue.then(async () => {
      if (!this.handles[source]) this.handles[source] = await fsp.open(path.join(this.dir, `${source}.pcm`), 'w+');
      const offset = Math.max(this.lengths[source] || 0, Math.round(startSample) * 2);
      let written = 0;
      while (written < pcm.length) {
        const result = await this.handles[source].write(pcm, written, pcm.length - written, offset + written);
        if (!result.bytesWritten) throw new Error('音频写盘未完成');
        written += result.bytesWritten;
      }
      this.lengths[source] = offset + pcm.length;
      return offset / 32;
    }).finally(() => { this.pending--; });
    this.queue = operation.catch(() => {}); return operation;
  }
  async snapshot(target = 'mixed.wav') { await this.queue; for (const h of Object.values(this.handles)) await h.sync(); return mixPcm(this.dir, target); }
  async close() { await this.queue; for (const h of Object.values(this.handles)) { await h.sync(); await h.close(); } this.handles = {}; await mixPcm(this.dir); await exportTracks(this.dir); }
}
async function mixPcm(dir, name = 'mixed.wav') {
  const sources = ['microphone', 'system'].filter(s => fs.existsSync(path.join(dir, `${s}.pcm`)));
  const sizes = await Promise.all(sources.map(async s => (await fsp.stat(path.join(dir, `${s}.pcm`))).size));
  const max = Math.max(0, ...sizes); const output = path.join(dir, name); const temp = output + '.part';
  const files = await Promise.all(sources.map(s => fsp.open(path.join(dir, `${s}.pcm`), 'r')));
  const out = await fsp.open(temp, 'w');
  try {
    await out.write(wavHeader(max));
    for (let offset = 0; offset < max; offset += 32000) {
      const len = Math.min(32000, max - offset); const blocks = await Promise.all(files.map(async f => { const b = Buffer.alloc(len); await f.read(b, 0, len, offset); return b; }));
      const mixed = Buffer.alloc(len);
      for (let i = 0; i < len; i += 2) { let sum = 0; for (const b of blocks) sum += b.readInt16LE(i); mixed.writeInt16LE(Math.max(-32768, Math.min(32767, sum)), i); }
      await out.write(mixed);
    }
    await out.sync();
  } finally { await out.close(); await Promise.all(files.map(f => f.close())); }
  await fsp.rename(temp, output); return output;
}
async function exportTracks(dir) {
  for (const source of ['microphone', 'system']) {
    const raw = path.join(dir, source + '.pcm'); if (!fs.existsSync(raw)) continue;
    const size = (await fsp.stat(raw)).size; const out = await fsp.open(path.join(dir, source + '.wav'), 'w');
    try { await out.write(wavHeader(size)); for await (const chunk of fs.createReadStream(raw)) await out.write(chunk); } finally { await out.close(); }
  }
}
module.exports = { AudioStore, wavHeader, mixPcm, exportTracks };
