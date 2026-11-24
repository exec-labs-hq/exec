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
    hidden: int,
    calibration: tuple[float, float],
    voices_by_split: dict[str, list[str]],
    clips: dict[str, list],
    val_reports: dict[str, dict],
    test_summary_by_model: dict[str, dict],
    winner_gate_key: str,
    non_albert_clean: dict,
) -> Path:
    winner_test = test_summary_by_model[winner_name]
    manifest = {
        "schema_version": 1,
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
        "splits_sha256": sha256_file(splits_path),
        "splits_summary": {
            sp: {
                "voices": len(voices_by_split[sp]),
                "positive_clips": len(clips[f"pos_{sp}"]),
                "negative_clips": len(clips[f"neg_{sp}"]),
            }
            for sp in ("train", "val", "test")
        },
        "architecture": {
            "window": 16,
            "embed_dim": 96,
            "hidden": hidden,
            "platt_calibration": [round(calibration[0], 5), round(calibration[1], 5)],
        },
        "gate": winner_test["gate"],
        "validation_at_selected_gate": {c: val_reports[c][winner_gate_key] for c in val_reports},
        "test_at_selected_gate": {
            **winner_test,
            "clean_excluding_albert": non_albert_clean,
            "candidate_comparison": {
                c: {
                    "clean_recall": test_summary_by_model[c]["recall"]["clean"],
                    "reverb_recall": test_summary_by_model[c]["recall"]["shoebox room reverb"],
                    "very_quiet_recall": test_summary_by_model[c]["recall"]["very quiet (-40 dB)"],
                    "loud_saturated_recall": test_summary_by_model[c]["recall"]["desk mic + saturation"],
                    "synthetic_speech_fa": test_summary_by_model[c]["false_wakes"]["synthetic_speech"],
                    "real_human_speech_fa": test_summary_by_model[c]["false_wakes"].get("real_human_speech"),
                }
                for c in test_summary_by_model
            },
        },
    }
    manifest_path = onnx_path.with_name("manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest_path
