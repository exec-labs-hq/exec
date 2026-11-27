"""Training and evaluation data pipeline for the "Hey Exec" wake classifier.

Loads frozen, speaker-family-disjoint and sentence-disjoint splits from
`splits.json` so documentation edits never reshuffle or leak into splits.
Embeddings come from openWakeWord's pinned mel and embedding ONNX graphs,
matching `packages/engine/execd/src/detect/wake_model.rs`.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import onnxruntime as ort

from wake_augment import vary
from wake_events import overdrive

RATE = 16000
MEL_BANDS, EMBED_FRAMES, WINDOW = 32, 76, 16
SPLITS_PATH = Path(__file__).with_name("splits.json")


def load_splits(path: Path = SPLITS_PATH) -> dict:
    return json.loads(path.read_text())


def _voices() -> list[str]:
    skip = {
        "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Wobble", "Good News",
        "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Zarvox", "Rocko",
    }
    out: list[str] = []
    res = subprocess.run(["say", "-v", "?"], capture_output=True, text=True, check=True)
    for line in res.stdout.splitlines():
        m = re.match(r"^(.+?)\s+en_\w+\s+#", line)
        if m and m.group(1).split(" (")[0] not in skip:
            out.append(m.group(1))
    return list(dict.fromkeys(out))


def _works(voice: str) -> bool:
    fd, raw = tempfile.mkstemp(prefix="wake-probe-", suffix=".wav")
    os.close(fd)
    probe = Path(raw)
    probe.unlink(missing_ok=True)
    try:
        subprocess.run(
            ["say", "-v", voice, "-o", str(probe), "--data-format=LEI16@16000", "hey exec"],
            capture_output=True,
            timeout=8,
        )
        return probe.exists() and probe.stat().st_size > 1000
    except subprocess.TimeoutExpired:
        return False
    finally:
        probe.unlink(missing_ok=True)


def voices() -> list[str]:
    return [v for v in _voices() if _works(v)]


def split_voices(splits: dict, available: set[str] | None = None) -> dict[str, list[str]]:
    """Return installed voices per split without ever moving a voice across splits."""
    avail = available if available is not None else set(voices())
    return {k: [v for v in vs if v in avail] for k, vs in splits["voices"].items()}


def _say(job: tuple[str, str, int, Path]) -> None:
    voice, text, rate, path = job
    if path.exists() and path.stat().st_size > 1000:
        return
    try:
        subprocess.run(
            ["say", "-v", voice, "-r", str(rate), "-o", str(path), "--data-format=LEI16@16000", text],
            capture_output=True,
            timeout=20,
        )
    except subprocess.TimeoutExpired:
        # A wedged speech service can write the whole file and then never exit; keep a complete WAV.
        if not _complete_wav(path):
            path.unlink(missing_ok=True)


def _complete_wav(path: Path) -> bool:
    if not path.exists():
        return False
    raw = path.read_bytes()
    idx = raw.find(b"data")
    return idx >= 0 and 1000 < int.from_bytes(raw[idx + 4:idx + 8], "little") <= len(raw) - idx - 8


def clip_cache_name(voice: str, rate: int, text: str) -> str:
    stem = re.sub(r"[^a-z0-9]+", "_", f"{voice}_{rate}".lower())
    return f"{stem}_{zlib.crc32(text.encode()):08x}.wav"


def synth(
    texts: list[str],
    voice_list: list[str],
    rates: list[int],
    cache: Path,
    fallback_cache: Path | None = Path("/tmp/wake-train-cache"),
) -> list[tuple[str, str, np.ndarray]]:
    """Synthesize `(voice, text, audio)` combinations once and cache on disk."""
    cache.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple[str, str, int, Path]] = []
    resolved: list[tuple[str, str, Path]] = []
    for v in voice_list:
        for t in texts:
            for r in rates:
                fname = clip_cache_name(v, r, t)
                target = cache / fname
                if not target.exists() and fallback_cache and (fallback_cache / fname).exists():
                    resolved.append((v, t, fallback_cache / fname))
                    continue
                resolved.append((v, t, target))
                if not target.exists():
                    jobs.append((v, t, r, target))
    if jobs:
        with ThreadPoolExecutor(8) as pool:
            list(pool.map(_say, jobs))
    return [(v, t, _read(p)) for v, t, p in resolved if p.exists() and p.stat().st_size > 1000]


def _read(path: Path) -> np.ndarray:
    raw = path.read_bytes()
    idx = raw.find(b"data")
    if idx < 0:
        return np.zeros(0, dtype=np.float32)
    size = int.from_bytes(raw[idx + 4:idx + 8], "little")
    payload = raw[idx + 8:idx + 8 + size]
    return np.frombuffer(payload[: len(payload) // 2 * 2], dtype="<i2").astype(np.float32)


def read_dir(folder: Path) -> list[np.ndarray]:
    """Every 16 kHz mono 16-bit WAV in `folder` (personal recordings from `record.sh`)."""
    return [a for p in sorted(folder.glob("*.wav")) if len(a := _read(p)) > 0] if folder.is_dir() else []


def _noise(n: int, rng: np.random.Generator) -> np.ndarray:
    white = rng.standard_normal(n)
    spec = np.fft.rfft(white)
    f = np.maximum(np.arange(len(spec)), 1)
    shape = rng.choice([0.0, 0.5, 1.0])
    out = np.fft.irfft(spec / f**shape, n)
    return (out / max(float(np.abs(out).max()), 1e-6)).astype(np.float32)


def stream(
    speech: np.ndarray,
    rng: np.random.Generator,
    loud: float = 0.25,
    min_db: float = -42.0,
    max_db: float = -2.0,
    augment: bool = True,
) -> tuple[np.ndarray, int]:
    """Place `speech` inside noisy lead/tail across `[min_db, max_db]` dBFS."""
    speech_db = float(rng.uniform(min_db, max_db))
    scaled = speech * (10.0 ** (speech_db / 20.0)) * 32767.0 / max(float(np.abs(speech).max()), 1.0)
    if augment and rng.random() < loud and speech_db > -18.0:
        scaled = overdrive(scaled, rng)
    if augment:
        scaled = vary(scaled, rng)
    lead = int(RATE * rng.uniform(1.4, 2.2))
    tail = int(RATE * rng.uniform(1.2, 1.8))
    total = lead + len(scaled) + tail
    floor_hi = min(-34.0, speech_db - 10.0)
    floor_lo = min(-62.0, floor_hi - 6.0)
    floor = (10.0 ** (float(rng.uniform(floor_lo, floor_hi)) / 20.0)) * 32767.0
    audio = _noise(total, rng) * floor
    audio[lead:lead + len(scaled)] += scaled
    return np.clip(audio, -32768, 32767).astype(np.float32), lead + len(scaled)


def decode_flacs(files: list[Path]) -> np.ndarray:
    """Decode FLAC files back to back into one 16 kHz float32 (int16-scale) array via ffmpeg."""
    quote = "'\\''"  # ffmpeg concat lists escape a single quote as '\''
    listing = "".join("file '" + str(p.resolve()).replace("'", quote) + "'\n" for p in files)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as tf:
        tf.write(listing)
        list_path = Path(tf.name)
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-nostdin", "-loglevel", "error",
                "-f", "concat", "-safe", "0", "-i", str(list_path),
                "-f", "s16le", "-acodec", "pcm_s16le", "-ar", str(RATE), "-ac", "1", "-",
            ],
            capture_output=True,
            check=True,
            timeout=120,
        )
        return np.frombuffer(proc.stdout, dtype="<i2").astype(np.float32)
    finally:
        list_path.unlink(missing_ok=True)


def load_corpus_blocks(root: Path, block_seconds: float = 45.0) -> list[np.ndarray]:
    """Read real human speech `.wav` or `.flac` tree into ~45 s 16 kHz int16-scale blocks."""
    if not root.exists():
        return []
    wavs = [p for p in sorted(root.rglob("*.wav")) if "_background_noise_" not in p.parts]
    flacs = sorted(root.rglob("*.flac"))
    target_len = int(RATE * block_seconds)
    gap = np.zeros(int(RATE * 0.35), dtype=np.float32)
    blocks: list[np.ndarray] = []
    buf: list[np.ndarray] = []
    acc = 0

    def push(seg: np.ndarray) -> None:
        nonlocal buf, acc
        if len(seg) == 0:
            return
        buf.append(seg)
        buf.append(gap)
        acc += len(seg) + len(gap)
        if acc >= target_len:
            blocks.append(np.concatenate(buf))
            buf, acc = [], 0

    for w in wavs:
        push(_read(w))

    if flacs:
        by_dir: dict[Path, list[Path]] = {}
        for f in flacs:
            by_dir.setdefault(f.parent, []).append(f)

        with ThreadPoolExecutor(8) as pool:
            for chapter_pcm in pool.map(decode_flacs, by_dir.values()):
                for start in range(0, len(chapter_pcm), target_len):
                    push(chapter_pcm[start:start + target_len])

    if buf:
        blocks.append(np.concatenate(buf))
    return blocks


class Embedder:
    """Offline runner for openWakeWord's mel and speech-embedding ONNX models."""

    def __init__(self, directory: Path) -> None:
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        self.mel = ort.InferenceSession(str(directory / "melspectrogram.onnx"), opts)
        self.emb = ort.InferenceSession(str(directory / "embedding_model.onnx"), opts)
        self._mel_in = self.mel.get_inputs()[0].name
        self._emb_in = self.emb.get_inputs()[0].name

    def embeddings(self, audio: np.ndarray) -> np.ndarray:
        if len(audio) < RATE:
            return np.zeros((0, 96), dtype=np.float32)
        mel = self.mel.run(None, {self._mel_in: audio[None, :].astype(np.float32)})[0].reshape(-1, MEL_BANDS)
        mel = mel / 10.0 + 2.0
        if len(mel) < EMBED_FRAMES:
            return np.zeros((0, 96), dtype=np.float32)
        starts = range(0, len(mel) - EMBED_FRAMES + 1, 8)
        batch = np.stack([mel[s:s + EMBED_FRAMES, :, None] for s in starts]).astype(np.float32)
        return self.emb.run(None, {self._emb_in: batch})[0].reshape(len(batch), -1)


def windows(emb: np.ndarray, speech_end: int | None) -> tuple[np.ndarray, np.ndarray]:
    """16-step classifier windows (`[N, 1536]`) and labels (`1` right after phrase end, `0` outside)."""
    if len(emb) < WINDOW:
        return np.zeros((0, WINDOW * 96), dtype=np.float32), np.zeros(0, dtype=np.int8)
    idx = np.arange(WINDOW, len(emb) + 1)
    ends = (idx - 1) * 1280 + EMBED_FRAMES * 160 + 240
    if speech_end is None:
        labels = np.zeros(len(idx), dtype=np.int8)
    else:
        d = (ends - speech_end) / RATE
        labels = np.where((0.0 <= d) & (d <= 0.35), 1, np.where((d < -0.45) | (d > 0.8), 0, -1)).astype(np.int8)
    keep = labels >= 0
    kept_idx = idx[keep]
    if len(kept_idx) == 0:
        return np.zeros((0, WINDOW * 96), dtype=np.float32), np.zeros(0, dtype=np.int8)
    stacked = np.stack([emb[j - WINDOW:j].reshape(-1) for j in kept_idx]).astype(np.float32)
    return stacked, labels[keep]
