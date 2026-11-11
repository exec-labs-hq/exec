# Physical voice QA

Use after implementation and canonical verification. GUI actions still use `scripts/qa/control.py --dev` with fresh inspected frames. Do not use global key injection or change default audio devices.

This is an attended local test. It speaks a known sentence through the real speakers into the real microphone, using the actual app AEC/VAD, authenticated provider and native playback. A private Core Audio tap records only the selected engine's output, without muting playback. It does not record the microphone or unrelated apps. macOS may require the person to grant audio recording permission; never bypass that prompt.

## Run

1. Start or reuse `EXEC_DEV_QA_ATTACH=1 make dev` under the main skill's process-ownership rules.
2. Capture the Console and activate Talk to Baymax. Inspect the companion until Listening settles. Use a quiet room and an actual speaker route; headphones do not feed the physical microphone. Do not silently reroute devices.
3. Find the current engine PID with a read-only process listing. Select the child `exec-audiod`/`execd` owned by the opted-in app, not an unrelated engine.
4. Run from the repository root, with a **new** private output directory:

```bash
python3 scripts/qa/voice_physical.py --engine-pid PID --output-dir /tmp/exec-voice-run-UNIQUE --record-room
```

The default 25-second run generates the question with `say`, starts bounded per-process capture, and plays the question with `afplay`. It requires at least 0.6 seconds of audible signal **after** the question ends. A stale reply before the question, an earcon, silence, failed permission or a changed engine is not successful evidence. Capture is capped at 45 seconds; files and the directory are private. No provider credentials are read by the script.

5. Inspect the companion after the run, mute/end, and verify the settled state. Do not repeat a click because its immediate frame has not updated yet. Check native call/usage persistence and errors.

## Evidence

- `question.txt` and `question.aiff`: the reproducible spoken fixture.
- `reply.wav`: actual native process output, including silence, at the tap's reported rate.
- `reply-after-question.wav`: mono analysis segment beginning after the question.
- `report.json`: levels, clipping fraction, internal gaps and repeated-waveform candidates.
- `capture.log` and `capture-error.log`: native capture startup/completion or failure.

`evidence_captured` means a usable recording exists, not that voice quality passed. The analyzer's voiced duration is an amplitude threshold, not speech recognition. Pauses and periodic tones can legitimately repeat. Candidate absence does not prove there was no perceptual stutter. Listen to the saved reply and combine evidence with local ASR.

## Optional local recognition

Use an isolated environment; do not alter project or system Python dependencies:

```bash
python3 -m venv /tmp/exec-voice-asr
/tmp/exec-voice-asr/bin/python -m pip install -r scripts/qa/voice-asr-requirements.txt
```

Download a public CTranslate2 Whisper model once using faster-whisper's documented model loader, saving it outside the repository. Then pass its existing directory explicitly; transcription itself never downloads models or uploads audio:

```bash
/tmp/exec-voice-asr/bin/python scripts/qa/voice_transcribe.py /tmp/exec-voice-run-UNIQUE/reply.wav --model /absolute/local/model-directory
```

The default check requires “The blue bicycle is beside the garden gate” once. With `--question`, also supply the corresponding `--expected` to the transcription command. A recognized answer is evidence that the physical input reached the model; it does not certify every phoneme or speaker hardware. Preserve WAV, JSON and screenshots for review. Do not upload recordings or retain unrelated ambient speech.

`--record-room` opts into a speaker-through-air check using FFmpeg's `avfoundation` input `none:default`. Omit it for process-output capture alone. Verify the microphone route before testing. Recording is bounded, private, stopped and reaped on every exit path; it includes ambient sound, so use it only for the authorized test. Raw PCM is flushed per packet and wrapped with an actual-length WAV header after stop, avoiding an observed AVFoundation shutdown problem that left WAV placeholder lengths. `room_capture` records duration, exit code and any forced stop. See [FFmpeg device syntax](https://ffmpeg.org/ffmpeg-devices.html#avfoundation).

The full `room.wav` should contain the fixture phrase twice (the generated question and Baymax's reply); use `--occurrences 2` for that file. Never treat the question alone as proof that Baymax answered. Cross-check the process recording independently. ASR can substitute similar words or miss a quiet ending; a failed text check is a finding to investigate, not proof of an application defect. Re-listen to the recording, use another local recognition model, or compare provider/engine PCM before changing production audio logic.

## CI boundary

`voice-tools` compiles the helper and tests buffer formats, bounds, invalid arguments, silent/truncated audio, repeated fragments, post-question gating and repeated-sentence detection **without** opening audio devices or requesting OS permission. It runs in full verification and `.github/workflows/voice-audio.yml`.

The physical speaker/mic/provider run requires an attended signed-in macOS session and is separate from credential-free PR CI. The existing `voice-integration` gate remains the real-engine, hardware-free regression.

API reference: [Apple Core Audio taps](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps). Local recognition: [faster-whisper](https://github.com/SYSTRAN/faster-whisper). The pinned PyAV version avoids an observed `metadata_errors` incompatibility with PyAV 19.
