"""Many-speaker speech for training and evaluation: Piper voices built from real human recordings.

Why: a classifier trained on a handful of macOS `say` voices learns those voices, not the phrase.
Measured on the v6 model: it fired on 88% of macOS voices but only 54-74% of unseen Piper
speakers. Piper's multi-speaker models were trained on recordings of ~1,000 real people
(LibriTTS-R, VCTK), so they cover accents, ages and vocal tracts that `say` never will.
License: only voices whose source recordings are CC BY 4.0 are used, because the trained model
ships commercially (L2-ARCTIC is CC BY-NC; most CMU ARCTIC extension speakers are unlicensed).
How it fits: `train_hey_exec.py` synthesizes positives and near-miss negatives here, splits
speakers with `split_of` (disjoint train/val/test per voice model), and caches WAVs on disk.
"""

from __future__ import annotations

import hashlib
import multiprocessing as mp
import urllib.request
import wave
import zlib
from pathlib import Path

import numpy as np

RATE = 16000
_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/en"

# name -> (path under _BASE, onnx sha256, speakers). Pinned so a rebuilt model hears the same voices.
VOICES: dict[str, tuple[str, str, int]] = {
    "en_US-libritts_r-medium": (
        "en_US/libritts_r/medium", "10bb85e071d616fcf4071f369f1799d0491492ab3c5d552ec19fb548fac13195", 904),
    "en_GB-vctk-medium": (
        "en_GB/vctk/medium", "fc3d92d266b1a6c03af2a38215e0eee430ca7fb360f641d7c3dcb17c7670c0f3", 109),
}


def split_of(speaker: int) -> str:
    """Speaker-disjoint split: one in ten speakers is test, one in ten is val, the rest train."""
    return {0: "test", 1: "val"}.get(speaker % 10, "train")


def speakers(voice: str, split: str) -> list[int]:
    return [s for s in range(VOICES[voice][2]) if split_of(s) == split]


def fetch_voices(directory: Path) -> None:
    """Download each pinned voice once; a digest mismatch is fatal, never silently retrained on."""
    directory.mkdir(parents=True, exist_ok=True)
    for name, (sub, digest, _) in VOICES.items():
        onnx, cfg = directory / f"{name}.onnx", directory / f"{name}.onnx.json"
        if not cfg.exists():
            urllib.request.urlretrieve(f"{_BASE}/{sub}/{name}.onnx.json", cfg)
        if not onnx.exists():
            urllib.request.urlretrieve(f"{_BASE}/{sub}/{name}.onnx", onnx)
        got = hashlib.sha256(onnx.read_bytes()).hexdigest()
        if got != digest:
            raise RuntimeError(f"{onnx} sha256 {got} != pinned {digest}")


def _cache_name(voice: str, speaker: int, text: str, variant: int) -> str:
    return f"{voice}_s{speaker}_{zlib.crc32(text.encode()):08x}_v{variant}.wav"


def _write_wav(path: Path, pcm: np.ndarray) -> None:
    tmp = path.with_suffix(".tmp")
    with wave.open(str(tmp), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(np.clip(pcm, -32768, 32767).astype("<i2").tobytes())
    tmp.rename(path)


def _synth_voice(job: tuple[Path, str, list[tuple[int, str, int]], Path]) -> None:
    from piper import PiperVoice, SynthesisConfig
    from scipy.signal import resample_poly

    voice_dir, voice, items, cache = job
    model = PiperVoice.load(voice_dir / f"{voice}.onnx")
    for speaker, text, variant in items:
        out = cache / _cache_name(voice, speaker, text, variant)
        if out.exists():
            continue
        # Prosody is drawn from a seed of the item itself, so a rebuild is bit-for-bit repeatable.
        rng = np.random.default_rng(zlib.crc32(out.name.encode()))
        cfg = SynthesisConfig(
            speaker_id=speaker,
            length_scale=float(rng.uniform(0.8, 1.35)),
            noise_scale=float(rng.uniform(0.45, 0.9)),
            noise_w_scale=float(rng.uniform(0.5, 1.0)),
        )
        audio = np.concatenate([c.audio_float_array for c in model.synthesize(text, cfg)])
        _write_wav(out, resample_poly(audio, 320, 441) * 32767.0)  # 22.05 kHz * 320/441 = 16 kHz


def synth(
    voice_dir: Path,
    items: list[tuple[str, int, str, int]],
    cache: Path,
    workers: int = 8,
) -> list[tuple[str, str, np.ndarray]]:
    """Render `(voice, speaker, text, variant)` items once; return `(speaker_key, text, audio)`."""
    cache.mkdir(parents=True, exist_ok=True)
    todo: dict[str, list[tuple[int, str, int]]] = {}
    for voice, speaker, text, variant in items:
        if not (cache / _cache_name(voice, speaker, text, variant)).exists():
            todo.setdefault(voice, []).append((speaker, text, variant))
    jobs = [(voice_dir, v, its[i::workers], cache) for v, its in todo.items() for i in range(workers)]
    if jobs:
        with mp.get_context("spawn").Pool(workers) as pool:
            pool.map(_synth_voice, [j for j in jobs if j[2]])
    out = []
    for voice, speaker, text, variant in items:
        path = cache / _cache_name(voice, speaker, text, variant)
        with wave.open(str(path), "rb") as w:
            pcm = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32)
        out.append((f"{voice}#{speaker}", text, pcm))
    return out
