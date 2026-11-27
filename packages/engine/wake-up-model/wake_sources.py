"""Every clip the classifier learns from or is judged on, per speaker-disjoint split.

What: positives ("Hey Exec" in each pronunciation), spoken near-miss negatives, and real human
speech, for `train`, `val` and `test`. macOS `say` voices are evaluation-only: Apple licenses
their output for personal, non-commercial use, so they never shape the shipped weights (which also
makes them a fully out-of-distribution check). Speakers never cross splits: Piper speakers split by
`wake_tts.split_of`, macOS voices by the frozen lists in `splits.json`, and real speech by
LibriSpeech subset (train: dev-other + test-other, val: dev-clean, test: test-clean; LibriSpeech
subsets have disjoint speakers).
Why one module: training, calibration and evaluation must see exactly the same definition, or a
"held-out" number silently stops being held out.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

import wake_data as wd
import wake_tts as tts

SPLITS = ("train", "val", "test")
REAL_SPEECH = {"train": ["dev-other", "test-other"], "val": ["dev-clean"], "test": ["test-clean"]}
MAC_RATES = {"train": [], "val": [175], "test": [175]}
# Spoken negatives per phrase: how many Piper speakers of the split say each one.
NEG_SPEAKERS = {"train": 40, "val": 10, "test": 10}
DOC_SPEAKERS = {"train": 6, "val": 2, "test": 2}


def trim(audio: np.ndarray, floor_db: float = -40.0, pad_s: float = 0.03) -> np.ndarray:
    """Cut leading and trailing silence, so a label "the phrase just ended" means just that.

    TTS clips end with up to ~0.3 s of silence; left in, the positive label lands late and the
    model learns to fire after the phrase instead of on it.
    """
    if len(audio) == 0:
        return audio
    frame = wd.RATE // 100
    n = len(audio) // frame
    if n == 0:
        return audio
    rms = np.sqrt((audio[: n * frame].reshape(n, frame).astype(np.float64) ** 2).mean(axis=1) + 1e-9)
    loud = np.where(20.0 * np.log10(rms / rms.max()) > floor_db)[0]
    pad = int(pad_s * wd.RATE)
    return audio[max(int(loud[0]) * frame - pad, 0): min((int(loud[-1]) + 1) * frame + pad, len(audio))]


def _pick(pool: list[int], count: int, rng: np.random.Generator) -> list[int]:
    return [int(s) for s in rng.choice(pool, size=min(count, len(pool)), replace=False)]


def piper_items(splits: dict, split: str, seed: int) -> tuple[list, list]:
    """`(voice, speaker, text, variant)` items for positives and spoken negatives of one split."""
    rng = np.random.default_rng(seed)
    pos, neg = [], []
    for voice in tts.VOICES:
        spk = tts.speakers(voice, split)
        pos += [(voice, s, t, 0) for s in spk for t in splits["positives"]]
    pool = [(v, s) for v in tts.VOICES for s in tts.speakers(v, split)]
    for texts, per in ((splits["negatives"][split]["short"], NEG_SPEAKERS[split]),
                       (splits["negatives"][split]["docs"], DOC_SPEAKERS[split])):
        for t in texts:
            for i in _pick(list(range(len(pool))), per, rng):
                neg.append((*pool[i], t, 0))
    return pos, neg


def load(splits: dict, mac_voices: dict[str, list[str]], voice_dir: Path, cache: Path, corpus: Path) -> dict:
    """Return `{split: {"pos": [(speaker, text, audio)], "neg": [audio], "real": [audio]}}`."""
    out: dict[str, dict] = {}
    for i, split in enumerate(SPLITS):
        p_items, n_items = piper_items(splits, split, seed=1000 + i)
        pos = tts.synth(voice_dir, p_items, cache / "piper")
        neg = [a for *_, a in tts.synth(voice_dir, n_items, cache / "piper")]
        voices = mac_voices[split]
        pos += [(f"say#{v}", t, a) for v, t, a in wd.synth(splits["positives"], voices, MAC_RATES[split], cache / "say")]
        neg += [a for *_, a in wd.synth(splits["negatives"][split]["short"], voices, MAC_RATES[split], cache / "say")]
        pos = [(s, t, trim(a)) for s, t, a in pos if len(a) > 0]
        real = [b for name in REAL_SPEECH[split] for b in wd.load_corpus_blocks(corpus / "LibriSpeech" / name)]
        out[split] = {"pos": pos, "neg": [a for a in neg if len(a) > 0], "real": real}
    return out
