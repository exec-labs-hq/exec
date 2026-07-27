# test/fixtures — golden audio for execd perception tests

All files: WAV, 16 kHz, mono, signed 16-bit. Consumed by the Rust tests in
`engine/execd/src/detect/` and `engine/execd/src/replay.rs` (run via
`cargo test` in `engine/`), and replayable by hand:

```bash
EXEC_SILERO_MODEL=… EXEC_SMART_TURN_MODEL=… \
  engine/target/release/execd --replay test/fixtures/speech_burst.wav
```

## What each fixture proves

| File                        | Contents                                                                                                | Expected events                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `speech_burst.wav` (6.0 s)  | 1 s noise floor → 0.8 s synthetic speech-like voice (formant syllables) → 4.2 s noise floor             | `speech_start` (~1.15 s), `speech_end` (~2.1 s), `turn_end` via the 3 s **fallback** (~4.85 s, no confidence — the buzz is not a finished sentence, the model must reject it) |
| `turn_question.wav` (7.4 s) | 1 s noise floor → “Please list all files in the current directory.” (macOS `say` TTS) → 4 s noise floor | `speech_start`, `speech_end`, then a **semantic** `turn_end` ~450 ms after the voice stops, confidence ≈ 0.98                                                                 |
| `tone_bursts.wav` (4.0 s)   | silence → 1 kHz tone → silence → 440 Hz tone → louder noise floor                                       | **no events at all** (beeps/noise must not read as speech)                                                                                                                    |

Every layout above was validated against the reference Python implementation
(pipecat’s Silero VAD + Smart Turn v3) when generated; the measured raw-audio
probabilities were 0.0146 (speech_burst — decisively incomplete) and 0.9854
(turn_question — decisively complete), so the assertions are far from the 0.5
decision boundary.

## What synthetic audio can and cannot prove

These fixtures validate **VAD timing, event ordering and plumbing** —
hysteresis debounce, pre-roll/tail gating, fallback ceilings, protocol
encoding. They **cannot validate semantic endpointing quality** (whether a
real, hesitating human sounds finished): TTS prosody is too clean — a
deliberately _incomplete_ TTS phrase still scored 0.70 (> 0.5) when probed,
which is why no “incomplete sentence” fixture exists. Judging real
mid-thought pauses needs a live microphone test (PLAN.md Phase 6 checklist).

## Regenerating

`generate.py` in this directory rebuilds all three files (byte-identical
except `turn_question.wav`, which depends on the local macOS `say` voice —
on other platforms substitute any short spoken _complete_ sentence). The
reference Python deps are pulled ad hoc; no project venv is needed:

```bash
uv run --with pipecat-ai --with onnxruntime python test/fixtures/generate.py
```
