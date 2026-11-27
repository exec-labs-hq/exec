"""Canonical wake confirmation gate and confidence-interval math.

Mirrors `packages/engine/execd/src/detect/wake.rs` chunk-for-chunk, including
warm-up (`None`) streak resets and cooldown suppression. Verified against
`gate_vectors.json` by both `test_wake_model.py` and the Rust test suite.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Iterable

VECTORS_PATH = Path(__file__).with_name("gate_vectors.json")

DEFAULT_THRESHOLD = 0.7
DEFAULT_CONFIRM_CHUNKS = 4
DEFAULT_CONFIRM_WINDOW = 5
DEFAULT_COOLDOWN_CHUNKS = 25
CHUNK_SECONDS = 0.08


def run_gate(
    scores: Iterable[float | None],
    threshold: float = DEFAULT_THRESHOLD,
    confirm_chunks: int = DEFAULT_CONFIRM_CHUNKS,
    confirm_window: int | None = DEFAULT_CONFIRM_WINDOW,
    cooldown_chunks: int = DEFAULT_COOLDOWN_CHUNKS,
) -> list[tuple[int, float]]:
    """Return `(chunk_index, triggering_score)` for every confirmed wake.

    Matches `WakeSpotter::push` in `execd/src/detect/wake.rs`:
    - While `cooldown > 0`, decrement `cooldown` and ignore the chunk.
    - On `None` (model warming up), reset `recent = 0`.
    - On `Some(s)`, shift `(s >= threshold)` into the `confirm_window`-bit mask;
      once `popcount >= confirm_chunks`, emit `(idx, s)`, clear `recent = 0`,
      and set `cooldown = cooldown_chunks`.
    """
    win = confirm_window if confirm_window is not None else confirm_chunks
    mask = (1 << win) - 1
    recent = 0
    cooldown = 0
    events: list[tuple[int, float]] = []

    for idx, raw in enumerate(scores):
        if cooldown > 0:
            cooldown -= 1
            continue
        if raw is None or (isinstance(raw, float) and math.isnan(raw)):
            recent = 0
            continue
        s = float(raw)
        bit = 1 if s >= threshold else 0
        recent = ((recent << 1) | bit) & mask
        if recent.bit_count() >= confirm_chunks:
            events.append((idx, s))
            recent = 0
            cooldown = cooldown_chunks
    return events


def gate_wakes(
    scores: Iterable[float | None],
    thr: float = DEFAULT_THRESHOLD,
    need: int = DEFAULT_CONFIRM_CHUNKS,
    window: int | None = DEFAULT_CONFIRM_WINDOW,
    cooldown: int = DEFAULT_COOLDOWN_CHUNKS,
) -> int:
    """Count wakes fired by `run_gate`."""
    return len(run_gate(scores, thr, need, window, cooldown))


def load_gate_vectors(path: Path = VECTORS_PATH) -> dict:
    return json.loads(path.read_text())


def wilson_ci(hits: int, total: int, z: float = 1.959963984540054) -> tuple[float, float]:
    """95% Wilson score interval for a binomial proportion `hits / total`."""
    if total <= 0:
        return (0.0, 1.0)
    p = hits / total
    z2 = z * z
    denom = 1.0 + z2 / total
    center = (p + z2 / (2.0 * total)) / denom
    half = (z / denom) * math.sqrt((p * (1.0 - p) + z2 / (4.0 * total)) / total)
    return (max(0.0, center - half), min(1.0, center + half))


def poisson_rate_ci(events: int, hours: float, alpha: float = 0.05) -> tuple[float, float]:
    """Exact Garwood 95% confidence interval for Poisson rate `events / hours`."""
    if hours <= 0.0:
        return (0.0, float("inf"))
    from scipy.stats import chi2

    lo = 0.0 if events == 0 else 0.5 * float(chi2.ppf(alpha / 2.0, 2 * events)) / hours
    hi = 0.5 * float(chi2.ppf(1.0 - alpha / 2.0, 2 * (events + 1))) / hours
    return (lo, hi)
