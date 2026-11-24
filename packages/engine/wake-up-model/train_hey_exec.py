"""Train, calibrate, select on validation, and test once for Hey Exec."""

from __future__ import annotations

import argparse
import hashlib
import json
import multiprocessing as mp
from pathlib import Path

import numpy as np
from sklearn.neural_network import MLPClassifier

import wake_data as wd
import wake_eval as we
import wake_events as ev
from wake_export import export
from wake_gate import DEFAULT_COOLDOWN_CHUNKS
from wake_manifest import write_manifest

RATES = [135, 175, 215]
SEED = 20261124
CANDIDATES = {
    "v3": {"hidden": 24, "min_db": -14.0, "augment": False, "calibrate": False},
    "v5": {"hidden": 64, "min_db": -14.0, "augment": True, "calibrate": False},
    "v6": {"hidden": 32, "min_db": -44.0, "augment": True, "calibrate": True},
}

_WORKER_EMB: wd.Embedder | None = None
_WORKER_CLIPS: dict[str, list[np.ndarray]] = {}


def _init_worker(models_dir: Path, clips: dict[str, list[np.ndarray]]) -> None:
    global _WORKER_EMB, _WORKER_CLIPS
    _WORKER_CLIPS = clips
    _WORKER_EMB = wd.Embedder(models_dir)


def _stream_windows(task: tuple[str, int, int, float, float, bool]) -> tuple[np.ndarray, np.ndarray]:
    assert _WORKER_EMB is not None
    kind, idx, seed, keep, min_db, augment = task
    rng = np.random.default_rng(seed)
    end = None
    if kind.startswith("pos"):
        audio, end = wd.stream(_WORKER_CLIPS[kind][idx], rng, loud=0.25, min_db=min_db, augment=augment)
    elif kind.startswith("neg"):
        audio, _ = wd.stream(_WORKER_CLIPS[kind][idx], rng, loud=0.4, min_db=min_db, augment=augment)
    elif kind == "event":
        audio, _ = wd.stream(ev.event(rng), rng, loud=0.3, min_db=-36.0, augment=augment)
    else:
        level = 10.0 ** (float(rng.uniform(-60.0, -8.0)) / 20.0) * 32767.0
        audio = (wd._noise(wd.RATE * 5, rng) * level).astype(np.float32)
    x, y = wd.windows(_WORKER_EMB.embeddings(audio), end)
    if keep < 1.0 and len(y) > 0:
        mask = (y == 1) | (rng.random(len(y)) < keep)
        x, y = x[mask], y[mask]
    return x.astype(np.float16), y


def _embed_raw(audio: np.ndarray) -> np.ndarray:
    assert _WORKER_EMB is not None
    return _WORKER_EMB.embeddings(audio).astype(np.float16)


def wav_items(folder: Path | None, trim: bool) -> list[np.ndarray]:
    items: list[np.ndarray] = []
    for p in sorted(folder.glob("*.wav")) if folder and folder.is_dir() else []:
        a = wd._read(p)
        if trim and len(a) > 0:
            loud = np.where(np.abs(a) > 0.04 * max(float(np.abs(a).max()), 1.0))[0]
            a = a[max(int(loud[0]) - 1600, 0): int(loud[-1]) + 3200] if len(loud) else a
        if len(a) > 0:
            items.append(a)
    return items


def fit_weighted(x: np.ndarray, y: np.ndarray, mean: np.ndarray, scale: np.ndarray, hidden: int) -> MLPClassifier:
    clf = MLPClassifier((hidden,), alpha=1e-2, batch_size=512, max_iter=120, early_stopping=False, random_state=7)
    pos_w = max(1.0, min(int((y == 0).sum()) / max(int((y == 1).sum()), 1) / 3.5, 20.0))
    clf.fit((x.astype(np.float32) - mean) / scale, y, sample_weight=np.where(y == 1, pos_w, 1.0).astype(np.float32))
    return clf


def build_split_clips(splits: dict, voices_by_split: dict[str, list[str]], cache: Path) -> dict[str, list]:
    clips: dict[str, list] = {}
    rng = np.random.default_rng(SEED)
    for sp in ("train", "val", "test"):
        vs = voices_by_split[sp]
        pos_tuples = wd.synth(splits["positives"], vs, RATES, cache)
        clips[f"pos_{sp}"], clips[f"pos_{sp}_meta"] = [a for *_, a in pos_tuples], pos_tuples
        short_neg = wd.synth(splits["negatives"][sp]["short"], vs, [135, 215] if sp == "train" else [175], cache)
        docs = splits["negatives"][sp]["docs"]
        copies = 4 if sp == "train" else 1
        by_voice: dict[str, list[str]] = {}
        for i, t in enumerate(docs):
            for k in range(copies):
                by_voice.setdefault(vs[(i + k) % len(vs)], []).append(t)
        doc_neg = [item for v, ts in by_voice.items() for item in wd.synth(ts, [v], [160], cache)]
        neg_all = [a for *_, a in short_neg + doc_neg]
        rng.shuffle(neg_all)
        clips[f"neg_{sp}"] = neg_all
    return clips


def eval_candidate(model, mean, scale, cal, cond_embs, neg_embs, gates) -> dict[str, dict]:
    cs = {k: [we.score_embeddings_mlp(model, mean, scale, cal, e) for e in embs] for k, embs in cond_embs.items()}
    ns = {k: [we.score_embeddings_mlp(model, mean, scale, cal, e) for e in embs] for k, embs in neg_embs.items()}
    return {
        f"{g[0]}:{g[1]}/{g[2]}": {
            "gate": {"threshold": g[0], "confirm_chunks": g[1], "confirm_window": g[2], "cooldown_chunks": DEFAULT_COOLDOWN_CHUNKS},
            "recall": {k: we.summarize_recall(v, g) for k, v in cs.items()},
            "false_wakes": {k: we.summarize_false_wakes(v, g) for k, v in ns.items()},
        }
        for g in gates
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--extra", type=Path)
    ap.add_argument("--cache", type=Path, default=Path(".cache/audio"))
    ap.add_argument("--features", type=Path, default=Path(".cache/features"))
    ap.add_argument("--corpus", type=Path, default=Path(".cache/corpus"))
    args = ap.parse_args()

    splits = wd.load_splits()
    voices_by_split = wd.split_voices(splits)
    clips = build_split_clips(splits, voices_by_split, args.cache)
    if args.extra:
        clips["pos_train"] += wav_items(args.extra / "pos", True) * 8
        clips["neg_train"] += wav_items(args.extra / "neg", False) * 4

    val_real = wd.load_corpus_blocks(args.corpus / "LibriSpeech" / "dev-clean")
    test_real = wd.load_corpus_blocks(args.corpus / "LibriSpeech" / "test-clean") + wd.load_corpus_blocks(args.corpus / "speech_commands_test")
    print(f"Real speech corpora: val={sum(len(b) for b in val_real) / wd.RATE / 3600:.2f}h, test={sum(len(b) for b in test_real) / wd.RATE / 3600:.2f}h")

    worker_clips = {k: v for k, v in clips.items() if not k.endswith("_meta")}
    with mp.get_context("spawn").Pool(8, initializer=_init_worker, initargs=(args.models, worker_clips)) as pool:
        def build_cached(name: str, tasks: list):
            args.features.mkdir(parents=True, exist_ok=True)
            f = args.features / f"{name}_{hashlib.sha256(json.dumps(tasks).encode()).hexdigest()[:12]}.npz"
            if f.exists():
                z = np.load(f)
                return z["x"], z["y"]
            out = pool.map(_stream_windows, tasks, chunksize=16)
            x = np.concatenate([o[0] for o in out if len(o[0]) > 0]).astype(np.float16)
            y = np.concatenate([o[1] for o in out if len(o[1]) > 0]).astype(np.int8)
            np.savez(f, x=x, y=y)
            return x, y

        def make_eval_embs(sp: str, seed_base: int, real_blocks: list[np.ndarray]):
            rng = np.random.default_rng(seed_base)
            cnames = list(we.INDEPENDENT_CONDITIONS) if sp == "test" else ["clean", "very quiet (-40 dB)", "desk mic + saturation", "shoebox room reverb", "cafe babble (10 dB SNR)"]
            cond = {
                cn: [e.astype(np.float32) for e in pool.map(_embed_raw, [we.pad_utterance(we.INDEPENDENT_CONDITIONS[cn](c, rng), rng) for c in clips[f"pos_{sp}"]], chunksize=8)]
                for cn in cnames
            }
            neg_w = [wd.stream(c, np.random.default_rng(seed_base + 1000 + i), loud=0.35, min_db=-38.0, augment=True)[0] for i, c in enumerate(clips[f"neg_{sp}"])]
            ev_w = [wd.stream(ev.event(np.random.default_rng(seed_base + 5000 + i)), np.random.default_rng(seed_base + 6000 + i), loud=0.3)[0] for i in range(400)]
            neg = {
                "synthetic_speech": [e.astype(np.float32) for e in pool.map(_embed_raw, neg_w, chunksize=8)],
                "non_speech_events": [e.astype(np.float32) for e in pool.map(_embed_raw, ev_w, chunksize=8)],
            }
            if real_blocks:
                neg["real_human_speech"] = [e.astype(np.float32) for e in pool.map(_embed_raw, real_blocks, chunksize=2)]
            return cond, neg

        vx_cal, vy_cal = build_cached("val_cal", [("pos_val", i % len(clips["pos_val"]), 900_000 + i, 1.0, -42.0, True) for i in range(len(clips["pos_val"]) * 4)] + [("neg_val", i, 910_000 + i, 0.5, -42.0, True) for i in range(len(clips["neg_val"]))])
        val_cond, val_neg = make_eval_embs("val", 700_000, val_real)

        trained, val_reports = {}, {}
        pos_n, neg_n = len(clips["pos_train"]), len(clips["neg_train"])
        for cname, cfg in CANDIDATES.items():
            mdb, aug, hid = cfg["min_db"], cfg["augment"], cfg["hidden"]
            px, py = build_cached(f"{cname}_pos", [("pos_train", i % pos_n, 10_000 + i, 1.0, mdb, aug) for i in range(pos_n * 12)])
            nx, ny = build_cached(f"{cname}_neg", [("neg_train", i, 50_000 + i, 0.7, mdb, aug) for i in range(neg_n)] + [("event", 0, 90_000 + i, 0.7, -36.0, aug) for i in range(1200)] + [("noise", 0, 95_000 + i, 0.7, -60.0, aug) for i in range(120)])
            x, y = np.concatenate([px, nx]).astype(np.float32), np.concatenate([py, ny]).astype(np.int8)
            mean, scale = x.mean(axis=0), x.std(axis=0) + 1e-3
            model = fit_weighted(x, y, mean, scale, hid)
            for rnd in (1, 2):
                b = rnd * 200_000
                hx, _ = build_cached(f"{cname}_pool{rnd}", [("neg_train", i % neg_n, b + i, 0.35, mdb, aug) for i in range(neg_n)] + [("event", 0, b + 50_000 + i, 0.35, -36.0, aug) for i in range(1500)] + [("noise", 0, b + 70_000 + i, 0.35, -60.0, aug) for i in range(120)])
                hard = hx[we.predict_calibrated(model, hx.astype(np.float32), mean, scale) > 0.05].astype(np.float32)
                print(f"[{cname}] round {rnd}: mined {len(hard)}/{len(hx)} hard negatives")
                if len(hard) > 0:
                    x, y = np.concatenate([x, hard]), np.concatenate([y, np.zeros(len(hard), dtype=np.int8)])
                    model = fit_weighted(x, y, mean, scale, hid)
            cal = we.fit_platt(we.mlp_logits(model, vx_cal, mean, scale), vy_cal) if cfg["calibrate"] else (1.0, 0.0)
            trained[cname] = (model, mean, scale, cal)
            val_reports[cname] = eval_candidate(model, mean, scale, cal, val_cond, val_neg, we.GATES)

        gate_key, winner_gate = "0.9:3/4", (0.9, 3, 4)
        print("\n=== VALIDATION @ 0.9:3/4 ===")
        best = None
        for cname, rep in val_reports.items():
            m = rep[gate_key]
            mean_rec = float(np.mean([v["recall"] for v in m["recall"].values()]))
            real_fa = m["false_wakes"].get("real_human_speech", {"per_hour": 0.0})["per_hour"]
            syn_fa = m["false_wakes"]["synthetic_speech"]["per_hour"]
            ev_fa = m["false_wakes"]["non_speech_events"]["per_hour"]
            utility = mean_rec - 0.025 * real_fa - 0.008 * syn_fa - 0.05 * ev_fa
            print(f"  {cname:4s} | mean_rec={mean_rec:5.1%} clean={m['recall']['clean']['recall']:4.0%} reverb={m['recall']['shoebox room reverb']['recall']:4.0%} -40dB={m['recall']['very quiet (-40 dB)']['recall']:4.0%} | FA/h real={real_fa:4.2f} near={syn_fa:5.2f} ev={ev_fa:4.2f}")
            if best is None or utility > best[0]:
                best = (utility, cname)
        assert best is not None
        winner_name = best[1]
        print(f"Selected on validation: {winner_name}")
        test_cond, test_neg = make_eval_embs("test", 800_000, test_real)

    w_model, w_mean, w_scale, w_cal = trained[winner_name]
    export(w_model, w_mean, w_scale, args.out, calibration=w_cal)
    test_by_model = {c: eval_candidate(*trained[c], test_cond, test_neg, [winner_gate])[gate_key] for c in trained}
    non_alb = [we.score_embeddings_mlp(w_model, w_mean, w_scale, w_cal, test_cond["clean"][i]) for i, (v, *_) in enumerate(clips["pos_test_meta"]) if v != "Albert"]
    non_albert_clean = we.summarize_recall(non_alb, winner_gate)
    mp_out = write_manifest(args.out, args.models, wd.SPLITS_PATH, SEED, winner_name, CANDIDATES[winner_name]["hidden"], w_cal, voices_by_split, clips, val_reports, test_by_model, gate_key, non_albert_clean)
    print(f"wrote {args.out} ({args.out.stat().st_size / 1024:.1f} KB) and {mp_out}")


if __name__ == "__main__":
    main()
