# Wake-up model: "Hey Exec"

Everything for training, calibrating, verifying, and shipping the `"Hey Exec"` wake-word classifier lives in this directory.

## Shipped artifacts and layout
- `hey_exec.onnx` (`96.4 KB`, `98,688` bytes) - 2-layer MLP (`16 x 96 -> 16 -> 1`) with input standardization folded into layer 1 and Platt calibration folded into layer 2. Copied as a raw binary asset into `packages/core/dist/voice-input/hey_exec.onnx`.
- `manifest.json` - provenance and integrity record (seed, git SHA, ONNX SHA-256, pinned base model and TTS voice digests, validation table at the selected gate, and the once-only held-out test result with 95% CIs). Verified against `hey_exec.onnx` by both Python and Core tests.
- `splits.json` - frozen `train` / `val` / `test` splits for macOS voices and negative sentences, plus the positive phrasings (both "ig-ZEK" and "EK-sek" pronunciations).
- `gate_vectors.json` + `wake_gate.py` - canonical `0.7` threshold, `4`-of-`5` confirmation window, and `25`-chunk (`2.0 s`) cooldown shared with `../execd/src/detect/wake.rs` and checked by parity tests on both sides.
- `train_hey_exec.py` - builds features, trains the candidates, mines hard negatives, calibrates, selects on `val`, tests once on `test`, and writes the manifest.
- `wake_tts.py`, `wake_sources.py`, `wake_corpus.py`, `wake_windows.py`, `wake_data.py`, `wake_augment.py`, `wake_events.py` - training data: who says what, in which split, under which augmentation.
- `wake_eval.py`, `wake_eval_augment.py`, `eval_robust.py`, `score_dir.py` - evaluation with DSP perturbations that are independent of the training augmentations.
- `test_wake_model.py` - unit tests for split disjointness, shared gate vectors, CIs, DSP independence, ONNX calibration parity, manifest SHA-256, and the size budget.
- `requirements.txt` - pinned Python 3.12 dependencies. `piper-tts` is training only and never ships in the app.

## Size and memory budget
The phrase model stays resident whenever wake listening is on, so it is budgeted like any always-on cache: at most `200 KB` (`MAX_ONNX_BYTES` in `train_hey_exec.py`, enforced by `test_wake_model.py`).
Candidates are therefore limited to 16 or 32 hidden units.
The shared `melspectrogram.onnx` + `embedding_model.onnx` (`2.4 MB`, openWakeWord v0.5.1) are unchanged.

## Training data (v7)
- Positives: about 1,000 real speakers rendered by Piper multi-speaker voices built from LibriTTS-R (904 speakers) and VCTK (109 speakers), both CC BY 4.0. Speakers split 80 / 10 / 10 by id, so `val` and `test` voices are never heard in training.
- macOS `say` voices are evaluation only. Apple licenses their output for personal, non-commercial use, so they never shape the shipped weights, and they double as a fully out-of-distribution check.
- Negatives: spoken near-misses ("hey Excel", "hey Essex", "hey ex" and more), non-speech events, and real human speech from LibriSpeech (CC BY 4.0): `train-clean-100` + `dev-other` + `test-other` for training (about 110 h), `dev-clean` for `val`, and `test-clean` for `test`. LibriSpeech subsets have disjoint speakers.
- Hard-negative mining: two rounds over every classifier window of the training speech.

## Why v7 replaced v6
v6 was trained on 15 macOS `say` voices only.
It woke on 88% of `say` voices but only 54-74% of unseen human-derived speakers, so it worked for some people and not others.

Same held-out `test` audio, each model at its own gate:

| Metric | v6 @ `0.9:3/4` | v7 @ `0.7:4/5` |
|---|---:|---:|
| Mean recall over 11 conditions | 57.8% | 95.6% |
| Clean recall | 57.0% | 98.3% |
| Very quiet (-40 dB) recall | 53.3% | 89.3% |
| Cafe babble (10 dB SNR) recall | 52.4% | 92.0% |
| Room reverb recall | 69.4% | 97.2% |
| False wakes on real human speech (5.24 h) | 3 | 1 |
| ONNX size | 192.5 KB | 96.4 KB |

## Validation selection
Candidates `h16` and `h32` were each fit, mined twice, Platt-calibrated, and scored on `val` across 30 gates.
The winner is the highest mean `val` recall with at most `0.2` false wakes per hour of real human speech and zero on non-speech events.
`h16 @ 0.7:4/5` won: 95.5% mean recall, 98.5% clean, 0 false wakes in 5.23 h of `dev-clean`.

## Held-out test (v7 @ `0.7:4/5`, touched once)
`test`: 540 positives from 102 unseen speakers plus 6 unseen macOS voices, independent perturbations, and 5.24 h of LibriSpeech `test-clean`.

| Metric | Value | 95% CI |
|---|---:|---:|
| Clean recall | 98.3% | 96.9% - 99.1% |
| Quiet (-30 dB) / very quiet (-40 dB) | 95.4% / 89.3% | 93.3% - 96.8% / 86.4% - 91.6% |
| Desk mic + saturation | 96.5% | 94.6% - 97.7% |
| Shoebox room reverb | 97.2% | 95.5% - 98.3% |
| Slow (0.85x) / fast (1.20x) | 97.0% / 96.1% | 95.2% - 98.2% / 94.1% - 97.4% |
| Pitch +2 / -2 semitones | 96.3% / 98.0% | 94.4% - 97.6% / 96.4% - 98.9% |
| Cafe babble 20 dB / 10 dB SNR | 95.4% / 92.0% | 93.3% - 96.8% / 89.5% - 94.0% |
| Clean recall, unseen Piper speakers / unseen macOS voices | 99.4% / 80.0% | per group in `manifest.json` |
| False wakes, real human speech | 1 in 5.24 h (0.19 / h) | 0.005 - 1.06 / h |
| False wakes, non-speech events | 1 in 0.61 h | 0.04 - 9.2 / h |
| Wakes on deliberate near-miss phrases | 26 in 0.44 h | 38 - 86 / h |

## Known limits and debugging real-mic misses
- Near-miss phrases that differ by one syllable ("hey Excel") still wake about 5% of the time.
- Personal recordings close the remaining gap per user and room: `./record.sh pos 25` + `./record.sh neg 120`, then `./run.sh --extra recordings`, then update `HEY_EXEC_SHA256` in `../../core/src/audio/wakeModels.ts`.
- Run with `EXEC_WAKE_DEBUG_DIR=/tmp/wake-debug` (off by default, local only, capped at 60 WAVs) and inspect captures via `python score_dir.py --models DIR --onnx hey_exec.onnx /tmp/wake-debug`.

## Rebuilding
`./run.sh` creates the venv, runs the unit tests, downloads the Piper voices and LibriSpeech once into `.cache/` (about 9 GB, gitignored), and writes `hey_exec.onnx` + `manifest.json`.
Delete `.cache/` afterwards to reclaim the space.
