# Wake-up model: "Hey Exec"

Everything for training, calibrating, verifying, and shipping the `"Hey Exec"` wake-word classifier lives in this directory.

## Shipped artifacts and layout
- `hey_exec.onnx` (`192.5 KB`, `197,124` bytes) - 2-layer MLP (`16 x 96 -> 32 -> 1`) with input standardization folded into layer 1 and Platt calibration folded into layer 2. Copied as a raw binary asset into `packages/core/dist/voice-input/hey_exec.onnx` (no base64 JS bundle bloat).
- `manifest.json` - provenance and integrity record (`seed`, `git_sha`, `onnx_sha256`, `splits_sha256`, pinned base model digests, validation selection table, and once-only held-out test metrics with 95% CIs). Verified against `hey_exec.onnx` by both Python and Core tests.
- `splits.json` - frozen speaker-family-disjoint and sentence-disjoint `train` / `val` / `test` splits. Editing repository `.md` files never reshuffles or leaks into splits.
- `gate_vectors.json` + `wake_gate.py` - canonical `0.9` threshold, `3`-of-`4` confirmation window, and `25`-chunk (`2.0 s`) cooldown shared with `../execd/src/detect/wake.rs` and checked by parity tests on both sides.
- `train_hey_exec.py`, `wake_data.py`, `wake_augment.py`, `wake_events.py`, `wake_export.py`, `wake_manifest.py` - reproducible training, hard-negative mining, and Platt calibration pipeline.
- `eval_robust.py`, `wake_eval.py`, `wake_eval_augment.py` - out-of-augmentation evaluation using independent DSP models (shoebox early reflections + Schroeder damped comb/allpass reverb, STFT phase-vocoder independent speed and pitch shifts, Chebyshev desk-bounce soft saturation, syllabic cafe babble + mains hum) and real human speech corpora.
- `test_wake_model.py` - unit tests for split disjointness, shared gate vectors, CIs, DSP independence, ONNX calibration parity, and manifest SHA-256.
- `requirements.txt` - pinned Python 3.12 dependencies (`numpy`, `onnx`, `onnxruntime`, `scikit-learn`, `scipy`).

## Runtime pipeline
`exec-audiod` (`../execd/src/detect/wake_model.rs`) runs three ONNX graphs per `80 ms` (`1280`-sample) frame while muted and `wake_listen=true`:
1. `melspectrogram.onnx` + `embedding_model.onnx` (`2.4 MB` total, openWakeWord v0.5.1, SHA-256 pinned, downloaded once).
2. `hey_exec.onnx` (`192.5 KB`, SHA-256 pinned, shipped locally).

Sessions use single-thread CPU execution without arena retention (`~16 MB` while listening, `0 MB` when off). Muting drains stale pre-mute capture frames before wake scoring, and muted mode never emits audio frames.

## Validation selection (`v3` vs `v5` vs `v6` on fixed unseen `val`, gate `0.9:3/4`)
All three candidates were trained on the identical `train` split (`15` voices across `11` speaker families, `3,052` negative clips, `early_stopping=False` to prevent same-stream window leakage, `sample_weight` instead of row duplication) and compared on `val` (`6` voices across `4` unseen speaker families, `54` positive clips, `187` unseen negative sentences, plus `5.23 h` of real human speech from LibriSpeech `dev-clean`):

| Candidate | ONNX size | Clean recall | Reverb recall | Very quiet (-40 dB) | Real speech FA/h (5.23 h) | Near-miss speech FA/h | Events FA/h |
|---|---:|---:|---:|---:|---:|---:|---:|
| `v3` (clean, h=24) | 144 KB | 85.2% | 24.1% | 68.5% | 3.44 / h | 43.05 / h | 0.00 / h |
| `v5` (aug -14..-2 dB, h=64) | 385 KB | 90.7% | 79.6% | 64.8% | 0.38 / h | 16.14 / h | 0.00 / h |
| **`v6` (aug -44..-2 dB + Platt, h=32)** | **192.5 KB** | **90.7%** | **81.5%** | **92.6%** | **0.00 / h** | **10.76 / h** | **0.00 / h** |

`v6` won on validation and was exported as `hey_exec.onnx`.

## Held-out test (`v6` @ `0.9:3/4`, touched once)
Evaluated once on `test` (`6` unseen voices across `5` unseen speaker families, `54` positive clips, independent `wake_eval_augment.py` perturbations, and `7.00 h` of unseen real human microphone speech from LibriSpeech `test-clean` + Google Speech Commands v0.02 test set):

| Metric | Value | 95% CI | Sample size |
|---|---:|---:|---|
| Clean recall (excl. MacinTalk novelty `Albert`) | 93.3% | 82.1% - 97.7% | 42 / 45 clips |
| Clean recall (all 6 test voices incl. `Albert`) | 81.5% | 69.2% - 89.6% | 44 / 54 clips |
| Desk mic + saturation recall | 77.8% | 65.1% - 86.8% | 42 / 54 clips |
| Cafe babble (20 dB SNR) recall | 77.8% | 65.1% - 86.8% | 42 / 54 clips |
| Higher / lower pitch (+2 / -2 st) recall | 79.6% / 72.2% | 67.1% - 88.2% / 59.1% - 82.4% | 54 clips |
| Shoebox room reverb recall | 75.9% | 63.1% - 85.4% | 41 / 54 clips |
| Fixed-pitch slow (0.85x) / fast (1.20x) recall | 74.1% / 74.1% | 61.1% - 83.9% | 40 / 54 clips |
| Quiet (-30 dB) / very quiet (-40 dB) recall | 68.5% / 59.3% | 55.3% - 79.3% / 46.0% - 71.3% | 54 clips |
| Cafe babble (10 dB SNR) recall | 61.1% | 47.8% - 73.0% | 33 / 54 clips |
| Real human speech false wakes (`test-clean` + Speech Commands) | 2.29 / h | 1.31 - 3.71 / h | 16 in 7.00 h |
| Dense synthetic near-miss speech false wakes | 15.80 / h | 3.26 - 46.17 / h | 3 in 0.19 h |
| Non-speech events (coughs, claps, laughs, hum) | 0.00 / h | 0.00 - 6.06 / h | 0 in 0.61 h |

## Known limits and debugging real-mic misses
- Positive training clips are still synthesized with macOS `say` voices; real-speaker positive recordings remain the primary domain gap to close per user/room (`./record.sh pos 25` + `./record.sh neg 120`, then `./run.sh --extra recordings`, then update `HEY_EXEC_SHA256` in `../../core/src/audio/wakeModels.ts`).
- Run with `EXEC_WAKE_DEBUG_DIR=/tmp/wake-debug` (off by default, local only, capped at 60 WAVs) and inspect captures via `python score_dir.py --models DIR --onnx hey_exec.onnx /tmp/wake-debug`.
