"""Persistent JSON-lines diarization worker.
Sherpa configuration adapted from Meet2Notes (MIT), commit
5a9fb849338888fbfe7c3a897dc2d7f375f92a3d, adapters/diarization/sherpa_onnx.py.
Copyright (c) 2026 Meet2Notes contributors. See third_party/Meet2Notes-LICENSE.
"""
import json
import sys
import wave
from pathlib import Path
import numpy as np
import sherpa_onnx as sherpa
from speaker_consolidation import consolidate

root = Path(__file__).resolve().parents[1] / "models" / "diarization"
models = {}
extractor = None

def emit(message):
    print(json.dumps(message, ensure_ascii=True), flush=True)

def engine(count):
    if count not in models:
        config = sherpa.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(root / "sherpa-onnx-pyannote-segmentation-3-0" / "model.int8.onnx")),
                num_threads=1, provider="cpu"),
            embedding=sherpa.SpeakerEmbeddingExtractorConfig(
                model=str(root / "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"), num_threads=1, provider="cpu"),
            clustering=sherpa.FastClusteringConfig(num_clusters=count if count > 0 else -1, threshold=0.7),
            min_duration_on=0.3, min_duration_off=0.5)
        if not config.validate():
            raise RuntimeError("Invalid model configuration")
        models.clear()
        models[count] = sherpa.OfflineSpeakerDiarization(config)
    return models[count]

def merge_speaker_fragments(audio, turns):
    global extractor
    if extractor is None:
        config = sherpa.SpeakerEmbeddingExtractorConfig(model=str(root / "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"), num_threads=1, provider="cpu")
        extractor = sherpa.SpeakerEmbeddingExtractor(config)
    profiles = {}
    # Up to three 6-second reference windows per cluster; short turns do not
    # independently establish a new voice. Exclude overlapping speech windows.
    for cluster in sorted({t['cluster'] for t in turns}):
        candidates = sorted((t for t in turns if t['cluster'] == cluster and t['endMs'] - t['startMs'] >= 1500), key=lambda t: t['endMs'] - t['startMs'], reverse=True)
        profiles[cluster] = []
        for turn in candidates:
            if any(other['cluster'] != cluster and min(other['endMs'], turn['endMs']) - max(other['startMs'], turn['startMs']) > 100 for other in turns):
                continue
            start = int(turn['startMs'] * 16)
            end = min(len(audio), int(turn['endMs'] * 16), start + 6 * 16000)
            samples = audio[start:end]
            if not len(samples) or float(np.sqrt(np.mean(samples * samples))) < 0.003:
                continue
            stream = extractor.create_stream()
            stream.accept_waveform(sample_rate=16000, waveform=samples)
            stream.input_finished()
            if extractor.is_ready(stream):
                profiles[cluster].append([float(x) for x in extractor.compute(stream)])
            if len(profiles[cluster]) >= 3:
                break
    return consolidate(turns, profiles)


for line in sys.stdin:
    request = {}
    try:
        request = json.loads(line)
        diarizer = engine(int(request.get("speakers", 0)))
        with wave.open(request["path"], "rb") as source:
            if source.getframerate() != 16000 or source.getnchannels() != 1 or source.getsampwidth() != 2:
                raise RuntimeError("Expected mono PCM16 16kHz WAV")
            audio = np.frombuffer(source.readframes(source.getnframes()), dtype="<i2").astype(np.float32) / 32768
        if len(audio) < 16000 or np.max(np.abs(audio), initial=0) < 0.001:
            turns = []
        else:
            turns = [{"startMs": round(x.start * 1000), "endMs": round(x.end * 1000), "cluster": int(x.speaker)} for x in diarizer.process(audio).sort_by_start_time()]
        baseline = [dict(t) for t in turns]
        diagnostics = {"rawClusters": len({t['cluster'] for t in turns}), "mode": "explicit-count"}
        if int(request.get("speakers", 0)) == 0 and turns:
            turns, diagnostics = merge_speaker_fragments(audio, turns)
        emit({"id": request["id"], "turns": turns, "diagnostics": diagnostics, **({"baselineTurns": baseline} if request.get("includeBaseline") else {})})
    except Exception as error:
        emit({"id": request.get("id"), "error": type(error).__name__ + ": " + str(error)[:300]})
