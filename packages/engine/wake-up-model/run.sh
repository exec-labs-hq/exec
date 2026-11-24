#!/usr/bin/env bash
# Retrain hey_exec.onnx and emit manifest.json. Needs macOS (`say` voices) and Python 3.12.
# Usage: ./run.sh [extra args for train_hey_exec.py, e.g. --extra recordings]
set -euo pipefail
cd "$(dirname "$0")"
export PYTHONDONTWRITEBYTECODE=1
[ -d .venv ] || { python3.12 -m venv .venv && .venv/bin/pip install -q -r requirements.txt; }
MODELS="${WAKE_BASE_MODELS:-.cache/base}"
if [ ! -f "$MODELS/melspectrogram.onnx" ]; then
  mkdir -p "$MODELS"
  base=https://github.com/dscripka/openWakeWord/releases/download/v0.5.1
  curl -fsSL -o "$MODELS/melspectrogram.onnx" "$base/melspectrogram.onnx"
  curl -fsSL -o "$MODELS/embedding_model.onnx" "$base/embedding_model.onnx"
fi
.venv/bin/python -m unittest discover -s . -p "test_*.py"
.venv/bin/python -u train_hey_exec.py --models "$MODELS" --out hey_exec.onnx --cache .cache/audio --features .cache/features --corpus .cache/corpus "$@"
