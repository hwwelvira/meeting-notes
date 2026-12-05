const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { MeetingEngine } = require('../app/engine.cjs');
const { snapshotTrack } = require('../app/speaker-feature.cjs');
test('next version identifies only selected source and removes inactive display labels without losing manual labels', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'next-source-test-'));
  const engine = new MeetingEngine(root, () => ({ asr: { apiKey: 'unused' } }));
  // Explicitly install the retained local experimental module for its own regression test.
  class LocalEngine extends MeetingEngine {}
  require('../app/speaker-feature.cjs').install(LocalEngine);
  engine.diarize = LocalEngine.prototype.diarize;
  engine.infer = LocalEngine.prototype.infer;
  try {
    const m = await engine.begin({ sources: ['microphone', 'system'] });
    assert.equal(m.diarizationSource, 'system');
    await engine.store.append('system', Buffer.alloc(64000), 0);
    await engine.store.append('microphone', Buffer.alloc(64000, 1), 0);
    m.durationMs = 2000;
    m.speakers['speaker-99'] = '过时标签';
    m.segments = [{ id: 'a', source: 'system', startMs: 0, endMs: 2000, text: 'a' }, { id: 'b', source: 'microphone', startMs: 0, endMs: 2000, text: 'b' }];
    engine.infer = async file => {
      assert.equal(path.basename(file), 'diarization-system.wav');
      const wav = await fs.readFile(file); assert.equal(wav.length, 64044); assert.equal(wav[44], 0);
      return { turns: [{ startMs: 0, endMs: 2000, cluster: 0 }], diagnostics: { rawClusters: 2, mergedClusters: 1, deferredClusters: 0 } };
    };
    await engine.diarize(m, true);
    assert.equal(m.segments[0].speakerId, 'speaker-1'); assert.equal(m.segments[1].speakerId, null);
    assert.equal(m.speakers['speaker-99'], undefined); assert.equal(m.speakerArchive['speaker-99'], '过时标签');
    assert.equal(m.speakerDiagnostics.source, 'system'); assert.equal(engine.python, undefined);
    await assert.rejects(snapshotTrack(engine.dir(m.id), '../other'), /无效/);
  } finally { await engine.shutdown(); await fs.rm(root, { recursive: true, force: true }); }
});
