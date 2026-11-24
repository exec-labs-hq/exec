"""Independent acoustic evaluation perturbations (never used in training).

Why: `wake_augment.py` drives training (exponential white-noise tail, coupled
polyphase speed+pitch resampling, 2nd-order Butterworth bandpass, hard clip).
Testing with those exact functions only measures in-distribution recall.

This module uses distinct physical/DSP models so `eval_robust.py` probes
out-of-augmentation generalization:
- `shoebox_reverb`: discrete early wall reflections + Schroeder damped feedback
  comb bank + series allpass diffuser.
- `phase_vocoder_stretch`: STFT phase-vocoder time stretch (duration changes,
  pitch stays fixed).
- `pitch_shift_fixed_tempo`: STFT stretch + resample (pitch shifts, duration
  stays fixed).
- `desk_mic_saturation`: Chebyshev Type I telephony/laptop filter + desk-bounce
  comb notch + `tanh` preamp soft saturation.
- `cafe_babble_and_hum`: syllabic-modulated speech-band babble + 60/120/180 Hz
  mains hum + transient key ticks.
"""

from __future__ import annotations

import numpy as np
from scipy.signal import cheby1, istft, lfilter, resample_poly, sosfilt, stft

RATE = 16000


def _damped_comb(x: np.ndarray, delay: int, feedback: float, damp: float) -> np.ndarray:
    """Schroeder feedback comb with one-pole high-frequency air absorption."""
    # H(z) = z^-D / (1 - damp * z^-1 - feedback * (1 - damp) * z^-D)
    a = np.zeros(delay + 1, dtype=np.float64)
    a[0] = 1.0
    a[1] = -damp
    a[delay] += -feedback * (1.0 - damp)
    b = np.zeros(delay + 1, dtype=np.float64)
    b[delay] = 1.0 - damp
    return lfilter(b, a, x.astype(np.float64)).astype(np.float32)


def _allpass(x: np.ndarray, delay: int, gain: float = 0.5) -> np.ndarray:
    b = np.zeros(delay + 1, dtype=np.float64)
    a = np.zeros(delay + 1, dtype=np.float64)
    b[0], b[delay] = -gain, 1.0
    a[0], a[delay] = 1.0, -gain
    return lfilter(b, a, x.astype(np.float64)).astype(np.float32)


def shoebox_reverb(x: np.ndarray, rt60: float = 0.55, wet: float = 0.65) -> np.ndarray:
    """Discrete early wall reflections + Schroeder parallel-comb / series-allpass room."""
    pad = np.concatenate([np.asarray(x, dtype=np.float32), np.zeros(int(RATE * 0.45), dtype=np.float32)])
    early = np.zeros_like(pad)
    for ms, gain in ((11.3, 0.42), (19.7, -0.31), (31.1, 0.24), (47.9, -0.18), (67.3, 0.14)):
        d = int(round(ms * RATE / 1000.0))
        if d < len(pad):
            early[d:] += gain * pad[:-d]
    tail = np.zeros_like(pad)
    for delay in (479, 547, 613, 677):
        fb = float(10.0 ** (-3.0 * (delay / RATE) / max(rt60, 0.1)))
        tail += _damped_comb(pad + 0.5 * early, delay, min(fb, 0.92), damp=0.32)
    diffused = _allpass(_allpass(0.25 * tail, 113, 0.5), 37, 0.5)
    out = pad + wet * (early + diffused)
    peak_in = max(float(np.abs(x).max()), 1.0)
    peak_out = max(float(np.abs(out).max()), 1.0)
    return (out / peak_out * peak_in).astype(np.float32)


def phase_vocoder_stretch(x: np.ndarray, rate: float) -> np.ndarray:
    """Change speaking rate (`rate > 1` faster, `< 1` slower) without pitch shift."""
    x = np.asarray(x, dtype=np.float32)
    if len(x) < 512 or abs(rate - 1.0) < 1e-3:
        return x.copy()
    n_fft, hop = 512, 128
    _, _, zxx = stft(x, fs=RATE, nperseg=n_fft, noverlap=n_fft - hop, boundary="zeros")
    n_bins, n_frames = zxx.shape
    if n_frames < 2:
        return x.copy()
    steps = np.arange(0.0, n_frames - 1, rate, dtype=np.float64)
    omega = 2.0 * np.pi * hop * np.arange(n_bins) / n_fft
    phase_acc = np.angle(zxx[:, 0]).astype(np.float64)
    out_spec = np.empty((n_bins, len(steps)), dtype=np.complex64)
    for out_i, t in enumerate(steps):
        idx = int(t)
        frac = t - idx
        c0, c1 = zxx[:, idx], zxx[:, min(idx + 1, n_frames - 1)]
        mag = (1.0 - frac) * np.abs(c0) + frac * np.abs(c1)
        out_spec[:, out_i] = (mag * np.exp(1j * phase_acc)).astype(np.complex64)
        dphi = np.angle(c1) - np.angle(c0) - omega
        dphi -= 2.0 * np.pi * np.round(dphi / (2.0 * np.pi))
        phase_acc += omega + dphi
    _, y = istft(out_spec, fs=RATE, nperseg=n_fft, noverlap=n_fft - hop, boundary=True)
    peak_in = max(float(np.abs(x).max()), 1.0)
    peak_out = max(float(np.abs(y).max()), 1e-6)
    return (y / peak_out * peak_in).astype(np.float32)


def pitch_shift_fixed_tempo(x: np.ndarray, semitones: float) -> np.ndarray:
    """Shift pitch in semitones while preserving clip duration."""
    factor = float(2.0 ** (semitones / 12.0))
    stretched = phase_vocoder_stretch(x, 1.0 / factor)
    resampled = resample_poly(stretched, 100, max(1, int(round(100 * factor))))
    target = len(x)
    if len(resampled) >= target:
        return resampled[:target].astype(np.float32)
    return np.pad(resampled, (0, target - len(resampled))).astype(np.float32)


def desk_mic_saturation(x: np.ndarray, drive: float = 1.8) -> np.ndarray:
    """Chebyshev narrowband mic + 1.2 ms desk-reflection comb notch + soft tanh drive."""
    x = np.asarray(x, dtype=np.float32)
    peak = max(float(np.abs(x).max()), 1.0)
    sos = cheby1(3, 1.5, [280, 3500], btype="band", output="sos", fs=RATE)
    y = sosfilt(sos, x).astype(np.float32)
    bounce = int(0.0012 * RATE)
    if len(y) > bounce:
        y[bounce:] = y[bounce:] + 0.35 * y[:-bounce]
    norm = y / max(float(np.abs(y).max()), 1.0)
    sat = np.tanh(drive * norm) / np.tanh(drive)
    return (sat * peak).astype(np.float32)


def cafe_babble_and_hum(n: int, rng: np.random.Generator) -> np.ndarray:
    """Non-stationary speech-band babble + 60 Hz harmonic hum + brief desk ticks."""
    t = np.arange(n, dtype=np.float32) / RATE
    out = np.zeros(n, dtype=np.float32)
    for _ in range(4):
        raw = rng.standard_normal(n).astype(np.float32)
        lo = float(rng.uniform(220, 480))
        hi = float(rng.uniform(1800, 3600))
        voiced = sosfilt(cheby1(2, 1.0, [lo, hi], btype="band", output="sos", fs=RATE), raw)
        mod_f = float(rng.uniform(2.5, 5.5))
        env = 0.55 + 0.45 * np.sin(2.0 * np.pi * mod_f * t + float(rng.uniform(0, 6.28)))
        out += (voiced * env).astype(np.float32)
    for h, amp in ((1, 0.25), (2, 0.12), (3, 0.06)):
        out += amp * np.sin(2.0 * np.pi * 60.0 * h * t + float(rng.uniform(0, 6.28))).astype(np.float32)
    for pos in rng.integers(0, max(n - 64, 1), size=max(1, n // RATE)):
        burst = int(rng.integers(24, 64))
        end = min(n, int(pos) + burst)
        out[int(pos):end] += (0.8 * rng.standard_normal(end - int(pos))).astype(np.float32)
    return (out / max(float(np.abs(out).max()), 1e-6)).astype(np.float32)
