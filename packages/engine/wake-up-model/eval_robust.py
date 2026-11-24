"""Out-of-augmentation robustness and real-speech evaluation for an exported Hey Exec ONNX model.

Usage:
    python eval_robust.py --models DIR --onnx hey_exec.onnx [--split val|test] [--corpus DIR] [--real DIR]

Uses independent DSP perturbations (`wake_eval_augment.py`) never seen during
training, frozen splits (`splits.json`), and optional real human speech corpora
plus personal microphone recordings (`record.sh`). Reports 95% confidence intervals.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import onnxruntime as ort

import wake_data as wd
import wake_eval as we


def print_recall_row(name: str, runs: list[np.ndarray], gate: tuple[float, int, int]) -> None:
    stats = we.summarize_recall(runs, gate)
    peaks = [float(s.max()) if len(s) else 0.0 for s in runs]
    print(
        f"  {name:28s} {stats['recall']:5.1%}  "
        f"(95% CI {stats['ci95'][0]:4.0%}-{stats['ci95'][1]:4.0%}, {stats['hits']:2d}/{stats['total']:2d})  "
        f"median_peak={np.median(peaks):.2f}"
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", type=Path, required=True)
    ap.add_argument("--onnx", type=Path, required=True)
    ap.add_argument("--split", choices=("val", "test"), default="test")
    ap.add_argument("--cache", type=Path, default=Path(".cache/audio"))
    ap.add_argument("--corpus", type=Path, default=Path(".cache/corpus"))
    ap.add_argument("--real", type=Path)
    args = ap.parse_args()

    splits = wd.load_splits()
    voices = wd.split_voices(splits)[args.split]
    pos_clips = [a for *_, a in wd.synth(splits["positives"], voices, [135, 175, 215], args.cache)]

    emb = wd.Embedder(args.models)
    sess = ort.InferenceSession(str(args.onnx))
    gate = (0.9, 3, 4)

    def hit(audio: np.ndarray) -> np.ndarray:
        return we.score_embeddings_onnx(sess, emb.embeddings(audio))

    rng = np.random.default_rng(5)
    print(f"Split='{args.split}' ({len(voices)} voices, {len(pos_clips)} clips), gate=0.9:3/4 (independent eval DSP):\n")
    for name, fn in we.INDEPENDENT_CONDITIONS.items():
        runs = [hit(we.pad_utterance(fn(c, rng), rng)) for c in pos_clips]
        print_recall_row(name, runs, gate)

    print("\n  spoken immediately after prior speech:")
    lead_clip = wd.synth(["what is on my calendar today"], voices[:1], [175], args.cache)[0][2]
    for gap in (1.0, 0.5, 0.25, 0.0):
        runs = []
        for c in pos_clips:
            combo = np.concatenate([we.scale_db(lead_clip, -8.0), np.zeros(int(wd.RATE * gap), dtype=np.float32), we.scale_db(c, -8.0)])
            runs.append(hit(we.pad_utterance(combo, rng)))
        print_recall_row(f"{gap:.2f} s after speech", runs, gate)

    real_root = (
        args.corpus / "LibriSpeech" / "dev-clean"
        if args.split == "val"
        else args.corpus / "LibriSpeech" / "test-clean"
    )
    blocks = wd.load_corpus_blocks(real_root)
    if args.split == "test":
        blocks += wd.load_corpus_blocks(args.corpus / "speech_commands_test")
    if blocks:
        fa = we.summarize_false_wakes([hit(b) for b in blocks], gate)
        print(
            f"\n  real human speech negatives: {fa['per_hour']:.2f} wakes/h "
            f"(95% CI {fa['ci95'][0]:.2f}-{fa['ci95'][1]:.2f}, {fa['events']} in {fa['hours']:.2f}h)"
        )

    if args.real and (args.real / "pos").is_dir():
        pos_wavs = sorted((args.real / "pos").glob("*.wav"))
        if pos_wavs:
            r = [hit(np.concatenate([np.zeros(wd.RATE * 2, dtype=np.float32), wd._read(p), np.zeros(wd.RATE, dtype=np.float32)])) for p in pos_wavs]
            print()
            print_recall_row(f"real mic recordings ({len(r)})", r, gate)
    if args.real and (args.real / "neg").is_dir():
        neg_wavs = sorted((args.real / "neg").glob("*.wav"))
        if neg_wavs:
            r = [hit(wd._read(p)) for p in neg_wavs]
            fa = we.summarize_false_wakes(r, gate)
            print(f"  real mic negatives: {fa['per_hour']:.2f} wakes/h ({fa['events']} in {fa['hours']:.2f}h)")


if __name__ == "__main__":
    main()
