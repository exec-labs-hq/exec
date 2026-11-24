"""Non-speech and abnormal-speech sounds that must never wake Exec.

Why: a model trained only on clean synthetic speech has never seen a cough, a shout that clips the
microphone, a clap or a keyboard, and guesses "Hey Exec" for them. These generators make such
sounds so the classifier learns they are not the phrase.
How it fits: `train_hey_exec.py` mixes them into the negative set and into the mining pool.
All generators return float32 audio at 16 kHz, 3 to 5 seconds, scaled to about +-1.
"""

import numpy as np

RATE = 16000


def _band(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    spec = np.fft.rfft(x)
    freq = np.fft.rfftfreq(len(x), 1 / RATE)
    spec[(freq < lo) | (freq > hi)] = 0
    return np.fft.irfft(spec, len(x))


def _place(out: np.ndarray, burst: np.ndarray, at: float) -> None:
    i = int(at * RATE)
    out[i:i + len(burst)] += burst[: max(0, len(out) - i)]


def cough(rng: np.random.Generator) -> np.ndarray:
    """One to four coughs or throat clears: a sharp noisy burst with a voiced growl, then decay."""
    out = np.zeros(RATE * 4)
    for at in rng.uniform(0.3, 3.0, rng.integers(1, 5)):
        n = int(RATE * rng.uniform(0.08, 0.4))
        env = np.exp(-np.linspace(0, rng.uniform(3, 9), n))
        attack = max(1, int(RATE * rng.uniform(0.002, 0.02)))
        env[:attack] *= np.linspace(0, 1, attack)
        body = _band(rng.standard_normal(n), rng.uniform(150, 600), rng.uniform(1800, 7000))
        growl = np.sin(2 * np.pi * rng.uniform(90, 260) * np.arange(n) / RATE + rng.uniform(0, 6))
        _place(out, (body + rng.uniform(0.2, 1.2) * growl * np.abs(body).max()) * env, at)
    return out


def laugh_or_sigh(rng: np.random.Generator) -> np.ndarray:
    """Voiced, rhythmic bursts (laughter) or one long breathy exhale (a sigh)."""
    out = np.zeros(RATE * 4)
    pitch = rng.uniform(120, 320)
    if rng.random() < 0.5:
        for k in range(int(rng.integers(3, 8))):
            n = int(RATE * rng.uniform(0.06, 0.14))
            t = np.arange(n) / RATE
            burst = sum(np.sin(2 * np.pi * pitch * h * t) / h for h in (1, 2, 3)) * np.hanning(n)
            _place(out, burst, 0.4 + k * rng.uniform(0.14, 0.24))
    else:
        n = int(RATE * rng.uniform(0.5, 1.6))
        _place(out, _band(rng.standard_normal(n), 300, 4000) * np.hanning(n), 0.8)
    return out


def clicks(rng: np.random.Generator) -> np.ndarray:
    """Keyboard, mouse and pen clicks, claps and door knocks."""
    out = np.zeros(RATE * 4)
    for at in rng.uniform(0.2, 3.8, rng.integers(2, 12)):
        n = int(RATE * rng.uniform(0.002, 0.06))
        low = rng.random() < 0.4
        x = rng.standard_normal(n)
        if low:
            x = _band(x, 40, 900) if n > 64 else x
        _place(out, x * np.exp(-np.linspace(0, rng.uniform(4, 10), n)), at)
    return out


def thump(rng: np.random.Generator) -> np.ndarray:
    n = int(RATE * rng.uniform(0.15, 0.5))
    t = np.arange(n) / RATE
    out = np.zeros(RATE * 4)
    _place(out, np.sin(2 * np.pi * rng.uniform(40, 140) * t) * np.exp(-t * rng.uniform(10, 30)), 1.0)
    return out


def noise_burst(rng: np.random.Generator) -> np.ndarray:
    out = np.zeros(RATE * 4)
    n = int(RATE * rng.uniform(0.2, 1.5))
    _place(out, _band(rng.standard_normal(n), rng.uniform(20, 800), rng.uniform(2000, 8000)) * np.hanning(n), 1.0)
    return out


def hum_and_tones(rng: np.random.Generator) -> np.ndarray:
    """Sustained tones: a hum, a beep, music-like notes."""
    t = np.arange(RATE * 4) / RATE
    out = np.zeros_like(t)
    for _ in range(int(rng.integers(1, 4))):
        f = rng.uniform(60, 1500)
        out += np.sin(2 * np.pi * f * t) * np.hanning(len(t)) * rng.uniform(0.3, 1.0)
    return out


EVENTS = [cough, cough, laugh_or_sigh, clicks, thump, noise_burst, hum_and_tones]


def event(rng: np.random.Generator) -> np.ndarray:
    x = EVENTS[int(rng.integers(len(EVENTS)))](rng)
    return (x / max(np.abs(x).max(), 1e-6)).astype(np.float32)


def overdrive(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """What a loud voice does to a microphone: heavy gain into hard clipping."""
    peak = max(np.abs(x).max(), 1.0)
    return np.clip(x / peak * 32767 * rng.uniform(2, 20), -32768, 32767).astype(np.float32)
