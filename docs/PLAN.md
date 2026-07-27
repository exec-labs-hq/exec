# Exec — End-to-End Re-Architecture Plan

Voice-first agentic coding harness. CLI first (npm), Tauri desktop shells later.
This document is the single source of truth for the rebuild: target architecture,
file-level delete/keep ledger, phases with exit criteria, protocols, quality rails.

---

## 1. Target architecture

```
┌────────────── clients (disposable views) ──────────────┐
│   Ink CLI (now)          Tauri panel (later)            │
└──────────────────┬──────────────────────────────────────┘
          client protocol (Snapshot + commands, typed)
┌──────────────────▼──────────────────────────────────────┐
│  exec-core (TypeScript, headless, zero native deps)      │
│  · session state machine + epoch/abort spine            │
│  · Kernel (agent loop) · providers · tools · hooks      │
│  · SpeechScheduler (sole speech owner, priorities)      │
│  · DualChannelParser (<spoken>/<screen>)                │
│  · STT/TTS connectors (Deepgram, ElevenLabs, OpenAI)    │
│  · dialogue policy: push-to-talk / handsfree            │
└──────────────────┬──────────────────────────────────────┘
          engine protocol (length-prefixed binary, versioned)
┌──────────────────▼──────────────────────────────────────┐
│  execd (Rust, one binary per platform)                   │
│  · cpal full duplex — mic + speaker on one clock        │
│  · WebRTC AEC3 + NS + AGC (webrtc-audio-processing)     │
│  · output ring buffer with instant flush                │
│  · Silero VAD + Smart Turn v3 via ort (ONNX)            │
│  · engine-side preroll, gated frame shipping            │
│  · all thresholds runtime-tunable via config messages   │
│  · --replay file.wav mode for CI without audio hardware │
└─────────────────────────────────────────────────────────┘
```

Principles:
- **Engine owns mechanism + perception facts** (frames, speech_start, turn_end,
  confidence). **Core owns decisions** (barge-in policy, capture, dialogue).
- **Epoch is the spine.** One monotonic counter in VoxSession. Every event,
  utterance, TTS chunk tagged. Barge-in = epoch++ + abort; stale work dies passively.
- **Core is headless from day one.** CLI is the first client, never the app.
  Both protocol seams survive unchanged into the Tauri shells.
- Kernel stays TypeScript (network-bound, SDK ecosystem). Rust owns only what
  must be realtime.

Latency budgets (instrumented in traces, not guessed):
- turn_end after silence: 200–450 ms · turn_end → first LLM token: 300–800 ms
- first spoken clause → TTS first byte: 150–300 ms
- **voice-to-voice < 1.5 s · barge-in → silence < 150 ms**

---

## 2. Current state (rebuild completed 2026-07-04)

Phases 0–6 landed in one parallel rebuild wave (four agents + integration);
every gap from the original audit is closed. The gates are green:
`npm run verify` = typecheck + eslint + 74 node tests + 47 cargo tests, plus
`cargo fmt --check` and `clippy -D warnings` on the engine.

What exists now:
- Epoch + AbortController spine end-to-end, including the kernel `confirm`
  seam (a barge-in during a pending permission prompt unwinds the turn
  immediately — the prompt is denied, never wedged).
- `SpeechScheduler` with answer > permission > narration priorities;
  stale-epoch narration steps cost zero LLM calls; SentenceBuffer clause
  flush at ~80 chars (220 hard cap) for low time-to-first-audio, which is
  now measured per turn into trace `timings.ttsTtfaMs`.
- Client seam: `src/cli` imports only `protocol/client.ts` (`SessionClient`);
  engine seam: `src/protocol/engine.ts` mirrors `engine/execd/src/protocol.rs`.
- execd (Rust): cpal full duplex, WebRTC AEC3 + NS + AGC2, flushable output
  ring, streaming MP3/PCM decode, Silero VAD v5 + Smart Turn v3 in-process
  via ort, gated frame shipping, `--replay` / `--loopback` for CI.
- `DialogueController`: one always-listening state machine; push-to-talk and
  handsfree are input policies over the same transitions; keypress barge-in
  universal, sustained-speech barge-in in handsfree.
- `exec doctor`: keys / engine handshake + AEC + devices / model cache / node.
- Model bootstrap: `~/.exec/models` auto-provisioned on first run
  (src/audio/models.ts; `scripts/provision-models.ts` for CI).

What remains is Phase 7 packaging (rename, npm publish, engine artifact
matrix) and the human live checklist (§8 below).

---

## 3. Target repo layout

> **Superseded (2026-07-05, updated 2026-07-08):** the repo is now a
> package-local monorepo — `packages/core` (exec-core), `packages/engine` (execd),
> `apps/desktop` (Tauri), with root commands centralized in `Makefile`. The
> canonical layout map is [`ARCHITECTURE.md`](ARCHITECTURE.md). The tree below
> is the *original* single-package plan, kept for phase history.

```
exec/
├── PLAN.md
├── package.json                # rename exec-core → final npm name at Phase 7
├── tsconfig.json
├── .github/workflows/ci.yml    # typecheck + lint + test (+ cargo later)
├── engine/                     # NEW — Rust cargo workspace
│   ├── Cargo.toml
│   └── execd/                   # binary crate: duplex + AEC + detect + protocol
├── src/
│   ├── index.tsx               # entry (thin: parse args → start core → mount CLI)
│   ├── config.ts · env.ts · secrets.ts
│   ├── protocol/               # NEW — the two seams, runtime-validated, versioned
│   │   ├── engine.ts           # wire messages to/from execd
│   │   └── client.ts           # Snapshot + session commands (formalized)
│   ├── kernel/                 # KEEP as-is (abort already threaded)
│   ├── providers/              # KEEP
│   ├── tools/                  # KEEP
│   ├── hooks/                  # KEEP
│   ├── skills/                 # KEEP
│   ├── core/                   # KEEP — session domain (voxSession, events,
│   │                           #   speechScheduler, dualChannelParser,
│   │                           #   sentenceBuffer, narration*, trace*, uiState…)
│   ├── audio/                  # NEW (P4) — EngineClient: spawn execd, speak the
│   │                           #   engine protocol; replaces voice/audio.ts
│   ├── voice/
│   │   ├── stt/                # MOVE deepgramSTT, openaiSTT, STTConnector here
│   │   ├── tts/                # MOVE elevenLabsTTS, TTSConnector here
│   │   ├── dialogue.ts         # NEW (P6) — always-listening state machine,
│   │   │                       #   replaces session.ts; PTT + handsfree = policies
│   │   └── factory.ts
│   ├── cli/                    # KEEP — Ink client; consumes protocol/client only
│   └── onboarding/             # KEEP
├── test/                       # KEEP node:test runner; add fixtures/ (golden PCM)
└── scripts/                    # KEEP smoke scripts (update targets as phases land)
```

---

## 4. File-level ledger — ✅ fully executed 2026-07-04

### Delete immediately (Phase 0 cleanup) — done
| File | Why |
|---|---|
| `_uisnap.tsx` (repo root) | scratch file at root |

`src/core/replayRunner.ts` and `src/core/streamJson.ts` were audited and
KEPT — `exec demo` and `exec replay` run through them.

### Delete at Phase 4 (execd replaces sox audio) — done
| File | Replaced by |
|---|---|
| `src/voice/audio.ts` (sox MicCapture + Playback) | `src/audio/engineClient.ts` |
| `SpeakPipe.suppressUntil` / `outputActive` logic in `src/voice/session.ts` | AEC — no suppression concept |

### Delete at Phase 5 (perception moves into execd) — done
| File | Replaced by |
|---|---|
| `src/voice/vad.ts` (RMS VAD) | Silero in execd |
| `src/voice/turn/rmsTurnDetector.ts` | execd events |
| `src/voice/turn/pipecatSmartTurnDetector.ts` | execd events |
| `src/voice/turn/factory.ts` | protocol config |
| `turn-detector/` entire Python project (401 MB venv, pipecat, uv) | ort inside execd |
| `scripts/turn-detector-smoke.ts` | `execd --replay` smoke |
| `package.json` scripts `turn:sync`, `turn:smoke` | `engine:build` / `engine:test` / `verify` |
| config keys `turnDetector`, `turnDetectorRunner`, `vadThreshold`, `vadSilenceMs` | engine config channel (`sileroVad*` / `smartTurn*` keys) |

### Delete at Phase 6 (dialogue state machine) — done
| File | Replaced by |
|---|---|
| `src/voice/session.ts` (VoiceController: tap/lock duality, dual VAD authorities, captureSerial juggling) | `src/voice/dialogue.ts` — one state machine, listening in every state |

### Keep unchanged (survivors)
`kernel/*` (Kernel, EventBus, registries, contextManager, types) ·
`providers/*` · `tools/*` · `hooks/*` · `skills/*` ·
`core/` voxSession, events, speechScheduler, dualChannelParser, sentenceBuffer,
narration, narrationSubscriber (demoted to sparse), faithfulness, prompts,
traceLogger, traceSubscriber, uiState, undo, asyncQueue ·
`voice/` STT/TTS connectors (relocated) · `cli/*` · `onboarding/*` · `test/*`.

~70 % of the TS codebase survives. This is a substrate replacement, not a rewrite.

---

## 5. Phases

### Phase 0 — rails + cleanup — ✅ done 2026-07-04
- [x] ESLint (typescript-eslint flat config) + Prettier; scripts `lint`, `format`.
- [x] `.github/workflows/ci.yml`: typecheck + lint + test + cargo fmt/clippy/test.
- [x] Delete `_uisnap.tsx`; replayRunner/streamJson audited (kept: demo/replay).
- [x] `src/protocol/client.ts`: Snapshot + `SessionClient` commands, runtime-
      validated at the seams (hand-rolled guards; zod unnecessary at this size).
- [x] STT/TTS files live in `voice/stt/`, `voice/tts/`.
- Exit met: gates green; `npm run exec` behavior unchanged.

### Phase 2.5 — speech polish — ✅ done 2026-07-04
- [x] `permission` priority in SpeechScheduler (answer > permission > narration);
      `speakPermission` rides the scheduler; direct-speak path gone.
- [x] Epoch check in NarrationSubscriber BEFORE `narrate()` — stale steps cost 0 LLM calls.
- [x] SentenceBuffer: clause flush at ≥ 80 chars (`softChars` tunable), 220 hard cap.
- [x] Time-to-first-audio measured per turn → trace `timings.ttsTtfaMs`
      (dialogue reports first TTS byte; session records the turn's first value).
- Exit met: ordering + preemption + stale-drop covered by tests.

### Phase 3 — client seam — ✅ done 2026-07-04
- [x] `cli/*` consumes only `protocol/client.ts` (`SessionClient`); grep-guarded:
      zero `src/cli` imports from `src/kernel` or `src/core`.
- Exit met: CLI compiles against the interface alone.

### Phase 4 — execd: Rust engine, duplex + AEC — ✅ done 2026-07-04
- [x] `engine/execd`: cpal full duplex at native device rate/format, resampled
      to 16 kHz mono s16le wire PCM (rubato windowed-sinc, anti-aliased).
- [x] **AEC shipped: WebRTC AEC3 + noise suppression + AGC2 via
      `webrtc-audio-processing` 2.1 (bundled build, meson/ninja), ~54 dB echo
      attenuation measured at 16 k/160-sample blocks.** The speex fallback was
      NOT compiled (webrtc builds fine here); `AecBackend` in `aec.rs` is the
      seam if another platform needs it, and `--no-default-features` yields an
      honest `aec:"none"`. Far-end reference = exactly the samples queued to
      the device.
- [x] Flushable utterance-tagged output ring; `played` per utterance id;
      device ring capped ≤ ~50 ms so barge-in flush stays inside the budget.
- [x] Protocol v1 exactly as specified (length-prefixed binary, versioned
      hello), mirrored in `src/protocol/engine.ts` + `protocol.rs`, spellings
      pinned by tests on both sides.
- [x] `--replay wav` + `--loopback` modes; streaming MP3 (symphonia) + pcm16k.
- [x] `src/audio/engineClient.ts`: binary resolution, handshake + version gate,
      crash respawn with capped backoff + config re-send, injected spawn for
      tests, `onDevices`/`onMetrics` surfaced. sox path deleted.
- [ ] Cross-compile artifact matrix — deferred to Phase 7 (packaging), where
      the release pipeline needs it. CI runs fmt/clippy/test on Linux.
- Exit milestone (speak over TTS on real speakers): implemented + loopback-
  verified; the on-hardware pass is in §8 Live verification below.

### Phase 5 — perception into execd — ✅ done 2026-07-04
- [x] Silero VAD v5 + Smart Turn v3 in-engine via ort; pipecat's Whisper
      log-mel front-end ported to Rust and pinned by a golden fixture (≤1e-4).
- [x] Events `speech_start` / `speech_end` / `turn_end {confidence}`;
      engine-side preroll; `ship_all=false` gating (start − preroll … end + tail);
      every threshold runtime-tunable via `config`.
- [x] Golden fixtures in `test/fixtures/` asserted via `--replay` (semantic
      turn end, fallback turn end, tone/noise non-trigger). Synthetic audio
      validates timing/plumbing — NOT endpointing quality (see §8).
- [x] Models auto-provisioned to `~/.exec/models` (src/audio/models.ts,
      `scripts/provision-models.ts` for CI) and passed via `config`.
- [x] Deleted: `turn-detector/` (401 MB), `voice/vad.ts`, `voice/turn/*`,
      turn scripts + legacy config keys.
- Exit met: sidecar gone; single turn authority; fixtures green in CI.

### Phase 6 — dialogue loop — ✅ done 2026-07-04
- [x] `voice/dialogue.ts` DialogueController: idle/capturing/working/speaking
      derived from live facts, mic frames flow in EVERY state (~500 ms preroll
      ring); replaced VoiceController (`session.ts` deleted).
- [x] Push-to-talk + handsfree = input policies over one machine; keypress
      barge-in universal; sustained speech (~300 ms, tunable, cancelled by
      speech_end) barges in during working/speaking when handsfree.
- [x] Barge-in order: engine.flush() first (<150 ms silence budget), then
      orch.interrupt(), then capture reopens seeded with preroll.
- [x] TTS chunks stream into `engine.play` and resolve on the played ack;
      abort = flush + tts.cancel; keyless TTS skips the engine entirely.
- [ ] Dialogue-policy prompt line (ambiguous ask → one short question) — in
      the system prompt via contextManager; judged live in §8.
- Exit checklist = §8 Live verification (needs a human at the machine).

### Phase 7 — ship CLI (2–3 days) — remaining work
- [ ] Rename package (`exec-core` → final name); `exec` = pure TS + `/engine-*`
      optionalDependencies (esbuild pattern), binary resolved at runtime.
- [ ] Release CI: tag → cargo cross-compile matrix (darwin-arm64/x64,
      win32-x64, linux-x64/arm64) → publish engine packages → publish main.
- [x] `exec doctor`: keys per config, engine handshake + AEC backend + devices,
      model cache, node version (`src/cli/doctor.ts`) — done 2026-07-04.
- [x] README quickstart — done 2026-07-04. Tauri shells start after publish.

---

## 6. Quality rails (hold every phase)

- CI green required: typecheck, eslint, node:test, cargo fmt/clippy/test
  (root command locally: `make gates`; core-only gate: `make verify`).
- Protocol boundaries runtime-validated (hand-rolled guards, no `any`
  crossing a seam — eslint enforces it inside `src/protocol/`).
- Every phase lands with unit tests + a live verification script under `scripts/`.
- Golden-audio fixtures are the regression net for all perception changes.
- Traces carry timing metrics from Phase 2.5 on — budgets measured, not guessed.
- Deletions happen in the same PR as their replacement (no zombie code).

## 7. Effort summary

| Phase | Effort | Status |
|---|---|---|
| 0 rails + cleanup | ½–1 d | ✅ 2026-07-04 |
| 2.5 speech polish | 1 d | ✅ 2026-07-04 |
| 3 client seam | 1 d | ✅ 2026-07-04 |
| 4 execd duplex + AEC | 1–2 wk | ✅ 2026-07-04 |
| 5 perception in execd | 3–5 d | ✅ 2026-07-04 |
| 6 dialogue loop | 1 wk | ✅ 2026-07-04 |
| 7 packaging | 2–3 d | doctor + README done; rename/publish open |

Critical path: 4 → 5 → 6. Phases 0–3 are prep that makes the substrate swap safe.

---

## 8. Live verification (human)

Everything below needs a person at a real machine — microphone, speakers,
ears. CI covers the same code paths through `--loopback`/`--replay` fakes,
but cannot judge how it *feels* or how CoreAudio behaves. Run `exec doctor`
first (it validates keys, engine handshake, AEC backend, devices, models),
then walk this list with `npm run exec`:

1. **Echo cancellation on speakers (Phase 4 exit milestone).** Ask something
   with a long spoken answer, talk over it on open speakers (no headphones):
   STT must transcribe only you — no fragments of Exec's own TTS in your
   transcript, no self-triggered turns.
2. **Barge-in latency.** Interrupt a long narration mid-sentence by key and
   (in handsfree) by just speaking: audio should cut to silence in well under
   150 ms — it should *feel* instant, and capture should keep your first
   syllables (preroll) in the new turn.
3. **Handsfree endpointing quality.** In `--lock` mode, speak with natural
   hesitations ("run the tests… actually, only the auth ones"): mid-thought
   pauses must NOT end your turn; finishing your sentence should end it
   within ~half a second. Synthetic fixtures cannot judge this — a
   deliberately incomplete TTS phrase still scored 0.70 when probed
   (test/fixtures/README.md), so only a hesitating human is a real test.
4. **Cough / background-noise immunity.** Coughs, keyboard noise, and brief
   room chatter during working/speaking must not barge in (sustain window);
   nearby conversation must not interrupt a push-to-talk session at all.
5. **Spoken permission flow.** Trigger a destructive action (e.g. a `rm`):
   the prompt is spoken after the in-flight answer chunk, waits for y/n, and
   a barge-in while it is queued/speaking denies it cleanly (no wedge).
6. **Dialogue feel.** An ambiguous ask should get one short spoken question
   back, not a monologue; long answers should lead with a short spoken
   summary while the full text stays on screen.
7. **Degraded modes.** Unplug the mic / revoke mic permission → Exec says the
   engine is unavailable and continues keyboard-only; `exec doctor` names the
   device problem while the loopback handshake still passes.
8. **Latency sanity over a session.** Watch `timings` in the trace JSONL
   (`ttsTtfaMs`, `roundTripMs`): time-to-first-audio should sit in the
   150–300 ms budget, voice-to-voice under ~1.5 s.
