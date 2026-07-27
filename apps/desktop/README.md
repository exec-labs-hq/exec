# app-native — Voice Agent Harness (Tauri v2)

A resident desktop voice agent with the pill as its default surface. First run
opens onboarding, onboarding can open the Exec Console once, and normal launches stay
background-only in the tray until the user summons Exec with right Option. The
Rust side is a **shell**: it owns the tray, hotkeys, and windows, but the brain
— the FSM, STT/LLM/TTS, audio — lives in the **TS core sidecar** (see
Architecture below). Every window is a disposable view onto the state the
sidecar broadcasts.

Built from the "Voice Agent Harness — End-to-End UI & Overlay Report" (v1.0, July 2026).

## Architecture (one brain, one contract; four faces)

The Rust shell owns the tray, the right Option push-to-talk ceremony, and the windows. The
*brain* behind them is the **TS core sidecar** — the only brain:

- The shell spawns the real Exec core (`packages/core`, `src/sidecar/main.ts` via
  `tsx`) as a child process speaking NDJSON over stdio
  (`src-tauri/src/sidecar/`). Real STT/LLM/TTS; audio is owned by the TS
  core's own `execd` engine — the Rust side never opens a capture stream.
- If the sidecar can't spawn or handshake, the app **still boots**: it logs
  the exact error (with fix guidance — is node installed? does
  `<voxroot>/node_modules/.bin/tsx` exist?), broadcasts `SessionState::Error`
  plus an `error` event carrying the underlying message, and the pill shows
  its error face. No panic, no silent idle.

The bridge feeds the `AppState` watch channel and the event vocabulary
(`src-tauri/src/ipc.rs`); windows and pumps only ever see that contract.

```
right Option / tray / webview invokes (×13)
        │
        ▼
  SidecarBridge (src-tauri/src/sidecar/) ⇄ tsx src/sidecar/main.ts ⇄ execd
        │  broadcasts state via tauri events (see src-tauri/src/ipc.rs)
        ▼
  [1] HUB      history / tasks / settings (opened from onboarding/tray/explicit UI)
  [2] OVERLAY  bottom-center pill (background summon surface)
  [3] TOAST    top-right background-result panels
  [4] ONBOARDING  first-run wizard
```

Rule: **UI never talks to network or audio.** The webview renders whatever state
the core broadcasts — it holds zero logic and can crash without killing a task.

## Two interaction modes

- **Mode 1 — push-to-talk:** hold `right Option` → speak → release → agent replies/acts.
- **Mode 2 — hands-free:** press `right Option` + `right Command` → session locks → full-duplex
  conversation with barge-in until dismissed.

## Layout

```
ui/                 React 19 + Vite; one page (index.html + main.tsx root,
                    mounted under StrictMode) per window
  overlay/          the pill — Pill.tsx face switcher + faces/, 9 states
                    (S0–S9), waveform, tool rows
  console/          Exec Console: sessions, tasks, skills, settings
  toast/            background-result toasts
  onboarding/       permission ladder + interactive tutorial (Wizard.tsx)
  shared/           events.ts (IPC contract mirror), ipc.ts helpers,
                    waveform.ts, sounds.ts (earcons are WebAudio-synthesized —
                    there are no sound asset files anywhere)
  shared/react/     the React seam every window imports (never raw ipc.on):
                    use-core-event (subscribe + StrictMode-safe teardown),
                    use-app-state, use-perms, once.ts (console:ready latch),
                    waveform.tsx (30 Hz audio:level → refs, never React state)
  styles/           index.css (single-source design system + Tailwind/Astryx bridge)
  fonts/            font binaries go here (not bundled — see ui/fonts/README.md)
src-tauri/
  src/main.rs       tray, hotkeys, window mgmt, activation policy, boot wiring
  src/sidecar/      NDJSON protocol + bridge to the TS core child process
  src/state.rs      the FSM state enum + AppState snapshot (the broadcast
                    contract; the values are PRODUCED by the sidecar bridge's
                    map_vox_state, not decided here — the sidecar is the brain)
  src/ipc.rs        event contract (Rust ⇄ WebView), §9 of the report
  src/overlay/      dock-tracking positioner · NSPanel setup
  src/context/      focused-app watcher · sensitive-field guard
```

## Dev

```bash
# from the repo root
make install           # installs package-local core + desktop deps
make dev               # builds execd first, then runs vite + cargo in background mode
make typecheck
cd apps/desktop/src-tauri && cargo check
```

## Deliberate stubs (week-1 spike honesty)

One heavy native piece is still a stub with loud comments so the app builds
everywhere: NSPanel conversion (`overlay/panel.rs` — plain always-on-top
window until the `tauri-nspanel` spike lands). The stub documents the real
crate to swap in.

## Fonts

Display and heading roles use the same primary Inter UI family.
`ui/fonts/README.md` says where to get it; CSS falls back to Instrument
Serif → Georgia so the app renders identically-shaped without it.
