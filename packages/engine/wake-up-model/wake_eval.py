"""Evaluation, Platt calibration, and metrics helpers for Hey Exec."""

from __future__ import annotations

import numpy as np
import onnxruntime as ort
from sklearn.linear_model import LogisticRegression

import wake_data as wd
import wake_eval_augment as ev_aug
from wake_gate import CHUNK_SECONDS, gate_wakes, poisson_rate_ci, wilson_ci

R = wd.RATE
GATES: list[tuple[float, int, int]] = [
    (0.9, 3, 3),
    (0.9, 3, 4),
    (0.85, 3, 4),
    (0.8, 3, 4),
    (0.8, 3, 5),
]


def mlp_logits(model, x: np.ndarray, mean: np.ndarray, scale: np.ndarray) -> np.ndarray:
    if len(x) == 0:
        return np.zeros(0, dtype=np.float32)
    normed = (x.astype(np.float32) - mean) / scale
    h = np.maximum(0.0, normed @ model.coefs_[0] + model.intercepts_[0])
    return (h @ model.coefs_[1] + model.intercepts_[1]).reshape(-1).astype(np.float32)


def fit_platt(logits: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    """Fit 1D Platt scaling `sigmoid(a * z + b)` on validation windows."""
    if len(logits) == 0 or len(np.unique(y)) < 2:
        return (1.0, 0.0)
    lr = LogisticRegression(C=1.0, solver="lbfgs", max_iter=200)
    lr.fit(logits.reshape(-1, 1), y.astype(int))
    a = float(lr.coef_[0, 0])
    b = float(lr.intercept_[0])
    if a <= 0.05:  # guard degenerate calibration
        return (1.0, 0.0)
    return (a, b)


def predict_calibrated(
    model,
    x: np.ndarray,
    mean: np.ndarray,
    scale: np.ndarray,
    calibration: tuple[float, float] = (1.0, 0.0),
) -> np.ndarray:
    z = mlp_logits(model, x, mean, scale)
    a, b = calibration
    zc = np.clip(a * z + b, -40.0, 40.0)
    return (1.0 / (1.0 + np.exp(-zc))).astype(np.float32)


def score_embeddings_onnx(sess: ort.InferenceSession, emb: np.ndarray) -> np.ndarray:
    """Run exported `hey_exec.onnx` across 16-step windows of `emb`."""
    if len(emb) < 16:
        return np.zeros(0, dtype=np.float32)
    in_name = sess.get_inputs()[0].name
    return np.array(
        [sess.run(None, {in_name: emb[j - 16:j].reshape(1, 16, 96)})[0][0, 0] for j in range(16, len(emb) + 1)],
        dtype=np.float32,
    )


def score_embeddings_mlp(
    model,
    mean: np.ndarray,
    scale: np.ndarray,
    calibration: tuple[float, float],
    emb: np.ndarray,
) -> np.ndarray:
    if len(emb) < 16:
        return np.zeros(0, dtype=np.float32)
    win = np.stack([emb[j - 16:j].reshape(-1) for j in range(16, len(emb) + 1)]).astype(np.float32)
    return predict_calibrated(model, win, mean, scale, calibration)


def scale_db(x: np.ndarray, db: float) -> np.ndarray:
    return (x / max(float(np.abs(x).max()), 1.0) * 32767.0 * (10.0 ** (db / 20.0))).astype(np.float32)


def with_babble(x: np.ndarray, rng: np.random.Generator, snr_db: float) -> np.ndarray:
    babble = ev_aug.cafe_babble_and_hum(len(x), rng)
    sig_rms = max(float(np.sqrt(np.mean(x.astype(np.float64) ** 2))), 1.0)
    bab_rms = max(float(np.sqrt(np.mean(babble.astype(np.float64) ** 2))), 1e-6)
    noise_gain = sig_rms * (10.0 ** (-snr_db / 20.0)) / bab_rms
    return (x + babble * noise_gain).astype(np.float32)


INDEPENDENT_CONDITIONS = {
    "clean": lambda x, r: scale_db(x, -8.0),
    "quiet (-30 dB)": lambda x, r: scale_db(x, -30.0),
    "very quiet (-40 dB)": lambda x, r: scale_db(x, -40.0),
    "desk mic + saturation": lambda x, r: ev_aug.desk_mic_saturation(scale_db(x, -4.0), drive=2.4),
    "shoebox room reverb": lambda x, r: ev_aug.shoebox_reverb(scale_db(x, -10.0), rt60=0.6, wet=0.75),
    "slow (0.85x, fixed pitch)": lambda x, r: ev_aug.phase_vocoder_stretch(scale_db(x, -8.0), 0.85),
    "fast (1.20x, fixed pitch)": lambda x, r: ev_aug.phase_vocoder_stretch(scale_db(x, -8.0), 1.20),
    "higher pitch (+2 st)": lambda x, r: ev_aug.pitch_shift_fixed_tempo(scale_db(x, -8.0), 2.0),
    "lower pitch (-2 st)": lambda x, r: ev_aug.pitch_shift_fixed_tempo(scale_db(x, -8.0), -2.0),
    "cafe babble (20 dB SNR)": lambda x, r: with_babble(scale_db(x, -8.0), r, 20.0),
    "cafe babble (10 dB SNR)": lambda x, r: with_babble(scale_db(x, -8.0), r, 10.0),
}


def pad_utterance(speech: np.ndarray, rng: np.random.Generator, floor_db: float = -54.0) -> np.ndarray:
    """Wrap an already-leveled clip in 2 s quiet room tone before and after."""
    lead, tail = R * 2, R * 2
    floor = (10.0 ** (floor_db / 20.0)) * 32767.0
    bg = ev_aug.cafe_babble_and_hum(lead + len(speech) + tail, rng) * floor
    bg[lead:lead + len(speech)] += speech
    return np.clip(bg, -32768, 32767).astype(np.float32)


def summarize_recall(score_arrays: list[np.ndarray], gate: tuple[float, int, int]) -> dict:
    thr, need, win = gate
    total = len(score_arrays)
    hits = sum(1 for s in score_arrays if gate_wakes(s, thr, need, win) >= 1)
    lo, hi = wilson_ci(hits, total)
    return {
        "hits": int(hits),
        "total": int(total),
        "recall": round(hits / max(total, 1), 4),
        "ci95": [round(lo, 4), round(hi, 4)],
    }


def summarize_false_wakes(score_arrays: list[np.ndarray], gate: tuple[float, int, int]) -> dict:
    thr, need, win = gate
    chunks = sum(len(s) for s in score_arrays)
    hours = chunks * CHUNK_SECONDS / 3600.0
    events = sum(gate_wakes(s, thr, need, win) for s in score_arrays)
    lo, hi = poisson_rate_ci(events, hours)
    return {
        "events": int(events),
        "hours": round(hours, 3),
        "per_hour": round(events / max(hours, 1e-9), 3),
        "ci95": [round(lo, 3), round(hi, 3)],
    }
