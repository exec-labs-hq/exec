# test/fixtures - golden audio for exec-audiod perception tests

All files: WAV, 16 kHz, mono, signed 16-bit. Consumed by the Rust tests in
`engine/execd/src/detect/` and `engine/execd/src/replay.rs` (run via
`cargo test` in `engine/`), and replayable by hand:

```bash
EXEC_SILERO_MODEL=... engine/target/release/exec-audiod --replay test/fixtures/speech_burst.wav
```

## What each fixture proves

| File                        | Contents                                                                                                | Expected events                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `speech_burst.wav` (6.0 s)  | 1 s noise floor -> 0.8 s synthetic speech-like voice (formant syllables) -> 4.2 s noise floor           | `speech_start` (~1.15 s), `speech_end` (~2.1 s), `turn_end` via the 3 s **fallback** (~4.85 s, no confidence - the buzz is not a finished sentence, the model must reject it) |
| `turn_question.wav` (7.4 s) | 1 s noise floor -> "Please list all files in the current directory." (macOS `say`) -> 4 s noise floor   | `speech_start`, `speech_end`, then fallback `turn_end` after the configured local silence ceiling                                                                             |
| `tone_bursts.wav` (4.0 s)   | silence -> 1 kHz tone -> silence -> 440 Hz tone -> louder noise floor                                   | **no events at all** (beeps/noise must not read as speech)                                                                                                                    |
| `wake/pos_heldout_*.wav` (3 files) | "Hey Exec" from held-out speakers (LibriTTS-R, VCTK Piper voices in the wake-up-model test split) that the v6 model missed | `wake` once each (`confidence >= THRESHOLD`), **zero shipped audio frames** while muted                                                                                 |
| `wake/neg_*.wav` (4 files)  | Near-miss phrases ("hey Jarvis", "hey Travis", "run the exec checks") plus real human Speech Commands   | **zero wakes**, zero shipped audio frames                                                                                                                                     |

Every layout above was validated against pipecat's Silero VAD when generated.
The assertions pin event ordering, rough timing, fallback closure, and false-trigger resistance.

## What synthetic audio can and cannot prove

These fixtures validate **VAD timing, event ordering and plumbing** -
hysteresis debounce, pre-roll/tail gating, fallback ceilings, protocol
encoding.
They **cannot validate provider endpointing quality** or whether a real, hesitating human sounds finished.
Judging real mid-thought pauses needs a live microphone test (PLAN.md Phase 6 checklist).

## Regenerating

`generate.py` in this directory rebuilds all three files (byte-identical
except `turn_question.wav`, which depends on the local macOS `say` voice -
on other platforms substitute any short spoken _complete_ sentence). The
reference Python deps are pulled ad hoc; no project venv is needed:

```bash
uv run --with pipecat-ai python test/fixtures/generate.py
```
