"""Worker-side feature building: clip -> augmented stream -> embeddings -> labelled windows.

Runs in a process pool (`init` once per worker, then `windows_for` / `real_windows` / `embed` per
task). Every task carries its own audio and seed, so workers hold no clip copies and the features
are identical on every rebuild (cacheable by the task description).
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

import wake_data as wd
import wake_events as ev

_EMB: wd.Embedder | None = None
_BABBLE: np.ndarray = np.zeros(0, dtype=np.int16)


def init(models_dir: Path, babble: np.ndarray) -> None:
    global _EMB, _BABBLE
    _EMB, _BABBLE = wd.Embedder(models_dir), babble


def _rms(x: np.ndarray) -> float:
    return max(float(np.sqrt(np.mean(x.astype(np.float64) ** 2))), 1.0)


def with_babble(audio: np.ndarray, speech: tuple[int, int], rng: np.random.Generator) -> np.ndarray:
    """Real people talking in the background, 5-25 dB under the phrase.

    Why: a desk is rarely silent; without this the model only ever hears the phrase alone.
    The babble is real train-split speech, so no val/test speaker leaks in.
    """
    if len(_BABBLE) <= len(audio):
        return audio
    start = int(rng.integers(0, len(_BABBLE) - len(audio)))
    bg = _BABBLE[start:start + len(audio)].astype(np.float32)
    gain = _rms(audio[speech[0]:speech[1]]) * 10.0 ** (-float(rng.uniform(5.0, 25.0)) / 20.0) / _rms(bg)
    return np.clip(audio + bg * gain, -32768, 32767).astype(np.float32)


def stream_for(
    kind: str, clip: np.ndarray | None, rng: np.random.Generator, min_db: float
) -> tuple[np.ndarray, int | None]:
    """Build one training stream; `end` is where the phrase ends, `None` for negatives."""
    if kind == "pos":
        clip = clip.astype(np.float32)
        audio, end = wd.stream(clip, rng, loud=0.25, min_db=min_db)
        if rng.random() < 0.35:
            audio = with_babble(audio, (max(end - len(clip), 0), end), rng)
        return audio, end
    if kind == "neg":
        audio, _ = wd.stream(clip.astype(np.float32), rng, loud=0.4, min_db=min_db)
        return audio, None
    if kind == "event":
        return wd.stream(ev.event(rng), rng, loud=0.3, min_db=-36.0)[0], None
    level = 10.0 ** (float(rng.uniform(-60.0, -8.0)) / 20.0) * 32767.0
    return (wd._noise(wd.RATE * 5, rng) * level).astype(np.float32), None


def windows_for(task: tuple[str, np.ndarray | None, int, float, float]) -> tuple[np.ndarray, np.ndarray]:
    """`(kind, clip, seed, keep, min_db)` -> float16 windows and int8 labels.

    `keep` subsamples negative windows (positives are always kept): adjacent 80 ms windows are
    nearly identical, so keeping all of them costs memory without adding information.
    """
    assert _EMB is not None
    kind, clip, seed, keep, min_db = task
    rng = np.random.default_rng(seed)
    audio, end = stream_for(kind, clip, rng, min_db)
    return _subsample(*wd.windows(_EMB.embeddings(audio), end), keep, rng)


def augmented_embeddings(block: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Real human speech at a random level, sometimes in a room, as float16 embeddings."""
    assert _EMB is not None
    x = block.astype(np.float32)
    x = x / max(float(np.abs(x).max()), 1.0) * 32767.0 * 10.0 ** (float(rng.uniform(-40.0, -3.0)) / 20.0)
    if rng.random() < 0.3:
        from wake_augment import room
        x = room(x, rng)[: len(x)].astype(np.float32)
    return _EMB.embeddings(x).astype(np.float16)


def real_windows(task: tuple[np.ndarray, int, float]) -> tuple[np.ndarray, np.ndarray]:
    """Real human speech windows: every one is a negative."""
    block, seed, keep = task
    rng = np.random.default_rng(seed)
    return _subsample(*wd.windows(augmented_embeddings(block, rng).astype(np.float32), None), keep, rng)


def _subsample(x: np.ndarray, y: np.ndarray, keep: float, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    if keep < 1.0 and len(y) > 0:
        mask = (y == 1) | (rng.random(len(y)) < keep)
        x, y = x[mask], y[mask]
    return x.astype(np.float16), y


def embed(audio: np.ndarray) -> np.ndarray:
    """Raw embeddings for evaluation streams (scored later by the candidate classifiers)."""
    assert _EMB is not None
    return _EMB.embeddings(audio.astype(np.float32)).astype(np.float16)
