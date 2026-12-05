const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
class Logger {
  constructor(dir, { maxBytes = 2 * 1024 * 1024, files = 5, maxRecordBytes = 16 * 1024, days = 7 } = {}) {
    Object.assign(this, { dir, maxBytes, files, maxRecordBytes, days });
    this.runId = randomUUID(); this.secrets = []; this.failed = false;
    fs.mkdirSync(dir, { recursive: true }); this.prune();
  }
  file(index = 0) { return path.join(this.dir, index ? `app.${index}.jsonl` : 'app.jsonl'); }
  setSecrets(values) { this.secrets = values.filter(v => typeof v === 'string' && v.length > 4); }
  clean(value, depth = 0, budget = { remaining: 256 }) {
    if (--budget.remaining < 0) return '[entry limit]';
    if (value instanceof Error) value = { name: value.name, message: value.message, stack: value.stack, code: value.code };
    if (typeof value === 'string') {
      let text = value.slice(0, 16000);
      for (const secret of this.secrets) text = text.split(secret).join('[REDACTED]');
      text = text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]').replace(/\bsk-[\w-]+/g, '[REDACTED]');
      return text.length > 8000 || value.length > 16000 ? text.slice(0, 8000) + '…[truncated]' : text;
    }
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (depth >= 5) return '[depth limited]';
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[binary omitted]';
    if (Array.isArray(value)) return value.slice(0, 30).map(v => this.clean(v, depth + 1, budget));
    if (typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 40).map(([k, v]) => [k, /api.?key|authorization|password|secret|cookie/i.test(k) ? '[REDACTED]' : this.clean(v, depth + 1, budget)]));
    return String(value);
  }
  prune() {
    for (let i = 0; i < this.files; i++) {
      const file = this.file(i);
      try { if (Date.now() - fs.statSync(file).mtimeMs > this.days * 86400000) fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  }
  write(event, data = {}, level = 'info') {
    try {
      const record = { time: new Date().toISOString(), runId: this.runId, level, event, data: this.clean(data) };
      let line = JSON.stringify(record) + '\n';
      if (Buffer.byteLength(line) > this.maxRecordBytes) line = JSON.stringify({ ...record, data: { truncated: true, preview: JSON.stringify(record.data).slice(0, Math.floor(this.maxRecordBytes / 8)) } }) + '\n';
      this.prune();
      const size = fs.existsSync(this.file()) ? fs.statSync(this.file()).size : 0;
      if (size + Buffer.byteLength(line) > this.maxBytes) {
        for (let i = this.files - 1; i >= 1; i--) {
          if (fs.existsSync(this.file(i))) fs.unlinkSync(this.file(i));
          if (fs.existsSync(this.file(i - 1))) fs.renameSync(this.file(i - 1), this.file(i));
        }
      }
      // Small synchronous records: no unbounded in-memory queue, and errors are
      // on disk before the UI returns. Never log PCM frames or streaming partials.
      fs.appendFileSync(this.file(), line); this.failed = false;
    } catch { this.failed = true; } // A full disk must not crash recording.
  }
}
module.exports = { Logger };
