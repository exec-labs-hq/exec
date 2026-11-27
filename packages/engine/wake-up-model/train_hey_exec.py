"""Train, calibrate, select on validation, and test once: the "Hey Exec" phrase classifier.

Usage: ./run.sh [--extra recordings]   (see README.md)

Data comes from `wake_sources.py` (about 1,000 speaker-disjoint voices, real human speech as
negatives). Candidates differ only in hidden width; the winner and its gate are chosen on `val`
under a false-wake budget, and `test` is touched once, for the record.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import multiprocessing as mp
import pickle
from pathlib import Path

import numpy as np
from sklearn.neural_network import MLPClassifier

import wake_corpus as wc
import wake_data as wd
import wake_eval as we
import wake_events as ev
import wake_sources as ws
import wake_tts as tts
import wake_windows as ww
from wake_export import export
from wake_gate import DEFAULT_COOLDOWN_CHUNKS
from wake_manifest import write_manifest

SEED = 20261127
# The phrase model stays resident whenever wake listening is on, so it is size-budgeted like any
# always-on cache: at most 200 KB on disk and in memory (16 * 96 inputs * hidden * 4 bytes).
HIDDEN = (16, 32)
MAX_ONNX_BYTES = 200 * 1024
POS_COPIES = 4  # augmented streams per training positive
MIN_DB = -44.0  # quietest training phrase level (dBFS peak)
# Gate grid searched on validation: (threshold, confirm_chunks, confirm_window).
GATES = [(t, n, w) for t in (0.5, 0.7, 0.8, 0.9, 0.95, 0.98) for n, w in ((1, 1), (2, 2), (2, 3), (3, 4), (4, 5))]
EXTRA_KEEP = 0.04  # share of the 100 h corpus windows trained on directly (~180k)
MINE_ROUNDS = 2  # fit, mine every window that still scores high, refit; twice
MINE_LIMIT = 60_000  # most hard negatives added per round (the highest-scoring ones)
# Most false wakes allowed per hour of dense real human speech on validation. Real desks are mostly
# quiet, so this is a strict worst case: 0.2/h is at most one wake in the 5.4 h of dev-clean.
REAL_FA_BUDGET = 0.2
VAL_CONDITIONS = ["clean", "very quiet (-40 dB)", "desk mic + saturation", "shoebox room reverb", "cafe babble (10 dB SNR)"]


def _i16(a: np.ndarray) -> np.ndarray:
    return np.clip(a, -32768, 32767).astype(np.int16)


def build(pool, cache: Path, name: str, fn, tasks: list, describe: list) -> tuple[np.ndarray, np.ndarray]:
    """Run `fn` over `tasks` in the pool, cached on disk by the task description."""
    cache.mkdir(parents=True, exist_ok=True)
    f = cache / f"{name}_{hashlib.sha256(json.dumps(describe).encode()).hexdigest()[:12]}.npz"
    if f.exists():
        z = np.load(f)
        return z["x"], z["y"]
    out = [o for o in pool.imap(fn, tasks, chunksize=8) if len(o[1]) > 0]
    x, y = np.concatenate([o[0] for o in out]), np.concatenate([o[1] for o in out]).astype(np.int8)
    np.savez(f, x=x, y=y)
    print(f"  built {name}: {len(y)} windows ({int((y == 1).sum())} positive)", flush=True)
    return x, y


def cached(cache: Path, name: str, describe, fn):
    """Pickle-cache an expensive, deterministic result (evaluation embeddings) by its inputs."""
    f = cache / f"{name}_{hashlib.sha256(json.dumps(describe).encode()).hexdigest()[:12]}.pkl"
    if f.exists():
        return pickle.loads(f.read_bytes())
    out = fn()
    f.write_bytes(pickle.dumps(out, protocol=pickle.HIGHEST_PROTOCOL))
    return out


def train_tasks(data: dict, split: str, base: int, pos_copies: int, keep: float) -> tuple[list, list]:
    """Tasks for one feature set: positives `pos_copies` times, every negative once, plus noises."""
    d = data[split]
    # Positive streams keep 12% of their own negative windows: "hey" alone, room tone before it.
    pos = [("pos", _i16(a), base + j, 0.12, MIN_DB) for j, (_, _, a) in enumerate(d["pos"] * pos_copies)]
    neg = [("neg", _i16(a), base + 300_000 + i, keep, MIN_DB) for i, a in enumerate(d["neg"])]
    noise = [("event", None, base + 600_000 + i, keep, -36.0) for i in range(1500)]
    noise += [("noise", None, base + 700_000 + i, keep, -60.0) for i in range(150)]
    tasks = pos + neg + noise
    describe = [(split, t[0], t[2], t[3], len(t[1]) if t[1] is not None else 0) for t in tasks]
    return tasks, describe


def moments(x: np.ndarray, step: int = 65_536) -> tuple[np.ndarray, np.ndarray]:
    """Per-feature mean and std in float64 chunks, without a full float32 copy of `x`."""
    s, sq = np.zeros(x.shape[1]), np.zeros(x.shape[1])
    for i in range(0, len(x), step):
        c = x[i:i + step].astype(np.float64)
        s += c.sum(axis=0)
        sq += (c * c).sum(axis=0)
    mean = s / len(x)
    return mean.astype(np.float32), (np.sqrt(np.maximum(sq / len(x) - mean * mean, 0.0)) + 1e-3).astype(np.float32)


def fit(x: np.ndarray, y: np.ndarray, mean: np.ndarray, scale: np.ndarray, hidden: int) -> MLPClassifier:
    clf = MLPClassifier((hidden,), alpha=1e-3, batch_size=1024, learning_rate_init=1e-3,
                        max_iter=30, early_stopping=False, random_state=7)
    # Positives are rare windows; weight them up, capped so a few mislabeled ones cannot dominate.
    pos_w = max(1.0, min(int((y == 0).sum()) / max(int((y == 1).sum()), 1) / 4.0, 20.0))
    xn = x.astype(np.float32)
    xn -= mean
    xn /= scale
    clf.fit(xn, y, sample_weight=np.where(y == 1, pos_w, 1.0).astype(np.float32))
    return clf


def eval_embeddings(pool, data: dict, split: str, conditions: list[str], seed: int) -> tuple[dict, dict]:
    """Embeddings for recall (each condition over every held-out positive) and false wakes."""
    rng = np.random.default_rng(seed)
    pos = data[split]["pos"]
    cond = {c: pool.map(ww.embed, [we.pad_utterance(we.INDEPENDENT_CONDITIONS[c](a, rng), rng) for _, _, a in pos], chunksize=8)
            for c in conditions}
    neg_streams = [wd.stream(a, np.random.default_rng(seed + 1000 + i), loud=0.35, min_db=-38.0)[0] for i, a in enumerate(data[split]["neg"])]
    ev_streams = [wd.stream(ev.event(np.random.default_rng(seed + 5000 + i)), np.random.default_rng(seed + 6000 + i), loud=0.3)[0] for i in range(400)]
    neg = {
        "near_miss_speech": pool.map(ww.embed, neg_streams, chunksize=8),
        "non_speech_events": pool.map(ww.embed, ev_streams, chunksize=8),
        "real_human_speech": pool.map(ww.embed, data[split]["real"], chunksize=2),
    }
    return cond, neg


def report(model, mean, scale, cal, cond: dict, neg: dict, gates: list) -> dict[str, dict]:
    score = lambda e: we.score_embeddings_mlp(model, mean, scale, cal, e.astype(np.float32))
    cs = {k: [score(e) for e in v] for k, v in cond.items()}
    ns = {k: [score(e) for e in v] for k, v in neg.items()}
    return {
        f"{g[0]}:{g[1]}/{g[2]}": {
            "gate": {"threshold": g[0], "confirm_chunks": g[1], "confirm_window": g[2], "cooldown_chunks": DEFAULT_COOLDOWN_CHUNKS},
            "recall": {k: we.summarize_recall(v, g) for k, v in cs.items()},
            "false_wakes": {k: we.summarize_false_wakes(v, g) for k, v in ns.items()},
        }
        for g in gates
    }


def breakdown(scores: list[np.ndarray], pos: list[tuple[str, str, np.ndarray]], gate: tuple) -> dict:
    """Clean recall per voice family and per pronunciation, so a weak accent cannot hide in a mean."""
    groups: dict[str, list[np.ndarray]] = {}
    for s, (speaker, text, _) in zip(scores, pos):
        groups.setdefault(f"voice:{speaker.split('#')[0]}", []).append(s)
        groups.setdefault(f"text:{text}", []).append(s)
    return {k: we.summarize_recall(v, gate) for k, v in sorted(groups.items())}


def mine(model, mean: np.ndarray, scale: np.ndarray, chunks) -> np.ndarray:
    """Every negative window the current model still scores above 0.05, highest first."""
    found, scores = [], []
    for c in chunks:
        p = we.predict_calibrated(model, c, mean, scale)
        found.append(c[p > 0.05])
        scores.append(p[p > 0.05])
    hard, s = np.concatenate(found), np.concatenate(scores)
    return hard[np.argsort(-s)[:MINE_LIMIT]]


def print_frontier(name: str, rep: dict[str, dict]) -> None:
    """One line per gate: mean val recall and false wakes, so a failed selection is explainable."""
    for key, m in rep.items():
        rec = np.mean([v["recall"] for v in m["recall"].values()])
        fa = m["false_wakes"]
        print(f"  [{name}] {key:>10s} recall {rec:6.1%} clean {m['recall']['clean']['recall']:6.1%}  "
              f"real {fa['real_human_speech']['events']:3d} ({fa['real_human_speech']['per_hour']:.2f}/h)  "
              f"near-miss {fa['near_miss_speech']['events']:3d}  events {fa['non_speech_events']['events']:3d}", flush=True)


def select(val_reports: dict[str, dict]) -> tuple[str, str, float]:
    """Highest mean validation recall among (candidate, gate) pairs inside the false-wake budget."""
    best: tuple[float, str, str] | None = None
    for cname, rep in val_reports.items():
        for key, m in rep.items():
            fa = m["false_wakes"]
            if fa["real_human_speech"]["per_hour"] > REAL_FA_BUDGET or fa["non_speech_events"]["events"] > 0:
                continue
            rec = float(np.mean([v["recall"] for v in m["recall"].values()]))
            # Ties go to the stricter gate: same recall, fewer chances to fire on near-misses.
            score = rec - 1e-3 * fa["near_miss_speech"]["per_hour"]
            if best is None or score > best[0]:
                best = (score, cname, key)
    if best is None:
        raise SystemExit("no candidate meets the validation false-wake budget; do not ship")
    return best[1], best[2], best[0]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--extra", type=Path, help="personal recordings: <dir>/pos/*.wav and <dir>/neg/*.wav")
    ap.add_argument("--voices", type=Path, default=Path(".cache/voices"))
    ap.add_argument("--cache", type=Path, default=Path(".cache/audio"))
    ap.add_argument("--features", type=Path, default=Path(".cache/features"))
    ap.add_argument("--corpus", type=Path, default=Path(".cache/corpus"))
    args = ap.parse_args()

    splits = wd.load_splits()
    mac = wd.split_voices(splits)
    tts.fetch_voices(args.voices)
    wc.fetch(args.corpus)
    data = ws.load(splits, mac, args.voices, args.cache, args.corpus)
    if args.extra:
        data["train"]["pos"] += [("mine", "", ws.trim(a)) for a in wd.read_dir(args.extra / "pos")] * 8
        data["train"]["neg"] += wd.read_dir(args.extra / "neg") * 4
    for sp in ws.SPLITS:
        d = data[sp]
        print(f"{sp}: {len(d['pos'])} positives, {len(d['neg'])} spoken negatives, "
              f"{sum(len(b) for b in d['real']) / wd.RATE / 3600:.2f} h real speech", flush=True)
    babble = _i16(np.concatenate(data["train"]["real"])[: wd.RATE * 60 * 20])

    with mp.get_context("spawn").Pool(8, initializer=ww.init, initargs=(args.models, babble)) as pool:
        tasks, describe = train_tasks(data, "train", 10_000, POS_COPIES, 0.5)
        x, y = build(pool, args.features, "train", ww.windows_for, tasks, describe)
        real = [(_i16(b), 2_000_000 + i, 0.3) for i, b in enumerate(data["train"]["real"])]
        rx, ry = build(pool, args.features, "train_real", ww.real_windows, real, [(r[1], len(r[0])) for r in real])
        mine_tasks, mine_desc = train_tasks(data, "train", 5_000_000, 0, 0.35)
        hx, _ = build(pool, args.features, "mine", ww.windows_for, mine_tasks, mine_desc)
        real_m = [(_i16(b), 6_000_000 + i, 0.3) for i, b in enumerate(data["train"]["real"])]
        hrx, _ = build(pool, args.features, "mine_real", ww.real_windows, real_m, [(r[1], len(r[0])) for r in real_m])
        cal_tasks, cal_desc = train_tasks(data, "val", 9_000_000, 2, 0.3)
        vx, vy = build(pool, args.features, "val_cal", ww.windows_for, cal_tasks, cal_desc)
        ext_tasks = wc.tasks(args.corpus / "LibriSpeech" / "train-clean-100", 3_000_000)
        extra = cached(args.features, "extra_emb", [len(ext_tasks), ext_tasks[0][0]],
                       lambda: [e for r in pool.imap(wc.chapter_embeddings, ext_tasks) for e in r])
        print(f"  extra speech: {sum(len(e) for e in extra) * 0.08 / 3600:.1f} h embedded", flush=True)
        sizes = {sp: [len(data[sp][k]) for k in ("pos", "neg", "real")] for sp in ("val", "test")}
        val_cond, val_neg = cached(args.features, "val_eval", [sizes["val"], VAL_CONDITIONS],
                                   lambda: eval_embeddings(pool, data, "val", VAL_CONDITIONS, 700_000))
        test_conds = list(we.INDEPENDENT_CONDITIONS)
        test_cond, test_neg = cached(args.features, "test_eval", [sizes["test"], test_conds],
                                     lambda: eval_embeddings(pool, data, "test", test_conds, 800_000))

    ex = wc.sample_windows(extra, EXTRA_KEEP, SEED)
    x, y = np.concatenate([x, rx, ex]), np.concatenate([y, ry, np.zeros(len(ex), np.int8)])
    hard_pool = np.concatenate([hx, hrx])
    del rx, ex, hx, hrx
    mean, scale = moments(x)
    trained, val_reports = {}, {}
    for hidden in HIDDEN:
        name = f"h{hidden}"
        model = fit(x, y, mean, scale, hidden)
        hard = np.zeros((0, x.shape[1]), np.float16)
        for r in range(MINE_ROUNDS):
            chunks = [*np.array_split(hard_pool, max(len(hard_pool) // 50_000, 1)), *wc.window_chunks(extra)]
            new = mine(model, mean, scale, chunks)
            hard = np.concatenate([hard, new.astype(np.float16)])
            print(f"[{name}] round {r + 1}: mined {len(new)} hard negatives", flush=True)
            model = fit(np.concatenate([x, hard]), np.concatenate([y, np.zeros(len(hard), np.int8)]), mean, scale, hidden)
        cal = we.fit_platt(we.mlp_logits(model, vx, mean, scale), vy)
        trained[name] = (model, mean, scale, cal)
        val_reports[name] = report(model, mean, scale, cal, val_cond, val_neg, GATES)
        print_frontier(name, val_reports[name])

    winner, gate_key, utility = select(val_reports)
    print(f"Selected on validation: {winner} @ {gate_key} (utility {utility:.3f})")
    g = val_reports[winner][gate_key]["gate"]
    gate = (g["threshold"], g["confirm_chunks"], g["confirm_window"])
    export(*trained[winner][:3], args.out, calibration=trained[winner][3])
    if args.out.stat().st_size > MAX_ONNX_BYTES:
        raise SystemExit(f"{args.out} is {args.out.stat().st_size} bytes, over the {MAX_ONNX_BYTES} budget")
    test = report(*trained[winner], test_cond, test_neg, [gate])[gate_key]
    clean = [we.score_embeddings_mlp(*trained[winner], e.astype(np.float32)) for e in test_cond["clean"]]
    test["clean_by_group"] = breakdown(clean, data["test"]["pos"], gate)
    path = write_manifest(args.out, args.models, wd.SPLITS_PATH, SEED, winner, trained[winner][3],
                          {sp: len(data[sp]["pos"]) for sp in ws.SPLITS}, val_reports, gate_key, test)
    print(f"wrote {args.out} ({args.out.stat().st_size / 1024:.1f} KB) and {path}")


if __name__ == "__main__":
    main()
