"""Training-only acoustic augmentations: synthetic reverberation, coupled speed/pitch, bandpass.

Used exclusively during training (`wake_data.py`). Evaluation (`eval_robust.py`) uses independent
DSP models in `wake_eval_augment.py` plus real human speech corpora so robustness is never measured
on the same generator family it was trained on.
"""

import numpy as np
from scipy.signal import butter, resample_poly, sosfilt

RATE = 16000


def room(x: np.ndarray, rng: np.random.Generator, tail: float | None = None, wet: float | None = None) -> np.ndarray:
    """Echo: the clip plus a decaying noise tail (`tail` seconds, `wet` = tail loudness vs voice)."""
    tail = rng.uniform(0.08, 0.8) if tail is None else tail
    wet = rng.uniform(0.15, 1.0) if wet is None else wet
    n = int(RATE * tail)
    ir = rng.standard_normal(n) * np.exp(-np.linspace(0, rng.uniform(4, 8), n)) * wet
    ir[0] = 1.0
    y = np.fft.irfft(np.fft.rfft(x, len(x) + n) * np.fft.rfft(ir, len(x) + n))
    return y[: len(x) + n // 2]


def tempo(x: np.ndarray, factor: float) -> np.ndarray:
    """Faster (factor > 1) or slower speech; pitch moves with it, like a different speaker."""
    return resample_poly(x, 100, int(round(100 * factor)))


def tinny(x: np.ndarray, low: float = 250, high: float = 3800) -> np.ndarray:
    """A thin laptop or earbud microphone: weak lows and rolled-off highs."""
    return sosfilt(butter(2, [low, high], "band", output="sos", fs=RATE), x)


def vary(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """A random mix of the above, each applied some of the time."""
    if rng.random() < 0.6:
        x = tempo(x, rng.uniform(0.82, 1.25))
    if rng.random() < 0.7:
        x = room(x, rng)
    if rng.random() < 0.3:
        x = tinny(x, rng.uniform(150, 400), rng.uniform(2800, 5500))
    return x
