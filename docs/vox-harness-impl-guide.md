# Exec Implementation Guide

This guide describes the current implementation shape for Exec.
It is intentionally practical: follow the existing seams before adding new ones.

## 1. Runtime Shape

Exec is a voice-capable desktop host for external coding harnesses.
Harness Host owns vendor protocol adapters and coding-session operations.
Voice Input Host owns audio transport, final transcription, and barge-in mechanics.

```
desktop UI
    |
typed Tauri commands and host protocols
    |
Harness Host + Voice Input Host
    |
execd audio substrate <-> realtime host
```

The desktop UI is disposable.
It renders host state and events, and it does not own vendor model logic, audio logic, or process lifecycle.

## 2. Harness Host

Harness Host is vendor-aware by design.
Each pack exposes only the models, slash commands, settings targets, lifecycle operations, and events its harness genuinely supports.
The host normalizes the transport boundary, not the vendor's product semantics.

Core responsibilities:

- Discover a harness installation and native configuration.
- Create, resume, and send to vendor sessions.
- Invoke harness-specific slash commands and respond to native approvals.
- Emit validated protocol events for the UI and durable ledger.

## 3. Voice Input Host

Realtime voice is a transport that produces final user task text.
Audio from execd is sent to the active realtime host.
Host audio is played through execd.
The selected harness conversation receives final transcripts through the desktop composer boundary.

The runtime has four wires:

- Mic PCM -> host audio input.
- Host audio output -> execd playback.
- Host tool call -> guarded task dispatch -> ticket.
- Task events -> floor-controlled host injection.

Barge-in is local-first.
When the user starts speaking, execd flushes playback before the host is asked to cancel its response.
Cancelling speech never cancels already-dispatched work.

## 4. Engine

execd owns mechanism and perception facts.

- Full-duplex capture and playback.
- WebRTC echo cancellation.
- VAD and turn facts.
- Playback flush.
- Replay fixtures for deterministic CI.

The engine does not decide what the assistant should do.
It reports audio facts to the core.

## 5. Harness capabilities

Harness packs describe their supported native capabilities.
Exec shows a control only when the selected harness supports it.
The renderer does not synthesize cross-harness slash commands, model switches, or approval flows.

## 6. Skills

Skills are progressive-disclosure packages.
Only names and descriptions belong in the always-loaded prompt.
Detailed instructions and contributed tools/hooks are loaded when the model selects a skill.

Keep skill packages boring:

- `SKILL.md` for instructions.
- `skill.json` for manifest metadata.
- Optional `tools/`, `hooks/`, and `resources/`.

## 7. Onboarding And Config

Desktop onboarding collects auth and required OS permissions.
Provider secrets remain server-side.
Realtime model and voice defaults are seeded into `model_profiles` on first store boot, then the table becomes the source of truth.

The root `.env.example` is a development template only.
Never expose provider secrets through `VITE_*`.

## 8. Implementation Order

1. Keep protocol changes schema-first and regenerate goldens.
2. Make task state durable before exposing it in UI.
3. Add UI only after the event contract and persistence path are stable.
4. Prefer targeted regression tests over broad snapshots.
5. Run the relevant gates from `docs/PLAN.md` before marking a task done.
