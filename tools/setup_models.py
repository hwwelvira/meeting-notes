"""Download public sherpa-onnx diarization models from the upstream release.
Model selection/download approach adapted from Meet2Notes (MIT); see notices.
"""
from pathlib import Path
import hashlib
import json
import shutil
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1] / "models" / "diarization"
ROOT.mkdir(parents=True, exist_ok=True)
BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
SEG_URL = BASE + "speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
EMB_URL = BASE + "speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"

def download(url, dest):
    if dest.exists():
        return
    print("Downloading", dest.name, flush=True)
    partial = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url, timeout=120) as source, partial.open("wb") as target:
        shutil.copyfileobj(source, target)
    partial.replace(dest)

seg = ROOT / "sherpa-onnx-pyannote-segmentation-3-0" / "model.int8.onnx"
if not seg.exists():
    archive = ROOT / "segmentation.tar.bz2"
    download(SEG_URL, archive)
    with tarfile.open(archive, "r:bz2") as package:
        for member in package.getmembers():
            if not (ROOT / member.name).resolve().is_relative_to(ROOT.resolve()) or member.issym() or member.islnk():
                raise RuntimeError("Unsafe archive path")
        package.extractall(ROOT, filter="data")
    archive.unlink()
embedding = ROOT / "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"
download(EMB_URL, embedding)
manifest = [{"path": str(p.relative_to(ROOT)), "sha256": hashlib.sha256(p.read_bytes()).hexdigest(), "url": u} for p, u in [(seg, SEG_URL), (embedding, EMB_URL)]]
(ROOT / "download-manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
print("Models ready", flush=True)
