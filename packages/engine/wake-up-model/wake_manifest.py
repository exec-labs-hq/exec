"""Manifest builder and integrity verification for Hey Exec ONNX artifacts."""

from __future__ import annotations

import hashlib
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def git_sha() -> str:
    try:
        out = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True)
        return out.stdout.strip()
    except Exception:
        return "unknown"


def write_manifest(
    onnx_path: Path,
    models_dir: Path,
    splits_path: Path,
    seed: int,
    winner_name: str,
    calibration: tuple[float, float],
    positives_per_split: dict[str, int],
    val_reports: dict[str, dict],
    gate_key: str,
    test: dict,
) -> Path:
    """Record what shipped, what it was chosen on (val), and how it did once on held-out test."""
    import wake_tts

    manifest = {
        "schema_version": 2,
        "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "git_sha": git_sha(),
        "seed": seed,
        "selected_candidate": winner_name,
        "onnx_file": onnx_path.name,
        "onnx_bytes": onnx_path.stat().st_size,
        "onnx_sha256": sha256_file(onnx_path),
        "base_models": {
            "melspectrogram.onnx": sha256_file(models_dir / "melspectrogram.onnx"),
            "embedding_model.onnx": sha256_file(models_dir / "embedding_model.onnx"),
        },
        "tts_voices": {name: {"sha256": v[1], "speakers": v[2]} for name, v in wake_tts.VOICES.items()},
        "splits_sha256": sha256_file(splits_path),
        "positives_per_split": positives_per_split,
        "platt_calibration": [round(calibration[0], 5), round(calibration[1], 5)],
        "gate": test["gate"],
        "validation_at_selected_gate": {c: val_reports[c][gate_key] for c in val_reports},
        "test_at_selected_gate": test,
    }
    manifest_path = onnx_path.with_name("manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest_path
