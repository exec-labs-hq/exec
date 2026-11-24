"""Score every WAV in a folder the exact way the Rust engine does, one line each.

Usage: python score_dir.py --models DIR --onnx hey_exec.onnx FOLDER
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import onnxruntime as ort

import wake_data as wd
from wake_eval import score_embeddings_onnx
from wake_gate import DEFAULT_CONFIRM_CHUNKS, DEFAULT_CONFIRM_WINDOW, DEFAULT_THRESHOLD, gate_wakes


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", type=Path)
    ap.add_argument("--models", type=Path, required=True)
    ap.add_argument("--onnx", type=Path, required=True)
    a = ap.parse_args()
    emb, sess = wd.Embedder(a.models), ort.InferenceSession(str(a.onnx))
    for p in sorted(a.folder.glob("*.wav")):
        x = wd._read(p)
        x = np.concatenate([np.zeros(wd.RATE), x, np.zeros(wd.RATE // 2)]).astype(np.float32)
        s = score_embeddings_onnx(sess, emb.embeddings(x))
        db = 20.0 * np.log10(max(float(np.sqrt((x ** 2).mean())), 1.0) / 32768.0)
        wakes = gate_wakes(s, DEFAULT_THRESHOLD, DEFAULT_CONFIRM_CHUNKS, DEFAULT_CONFIRM_WINDOW)
        peak = float(s.max()) if len(s) else 0.0
        hits = int((s >= DEFAULT_THRESHOLD).sum())
        print(
            f"{p.name:44s} level {db:6.1f} dB  peak {peak:.2f}  "
            f"pieces>={DEFAULT_THRESHOLD}: {hits:2d}  gate(3/4) wakes: {wakes}"
        )


if __name__ == "__main__":
    main()
