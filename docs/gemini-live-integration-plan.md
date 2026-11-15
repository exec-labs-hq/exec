# Gemini Live integration plan

Use Gemini 3.8 Live (`gemini-3.8-live`) for Baymax speech through the existing authenticated API. Keep provider credentials on the server and native PCM16 mono at 24 kHz.

## Invariants

- Clerk authentication, per-user limits, bounded start/idle/session deadlines remain enforced.
- All voices identify as Baymax. Puck is the friendly, energetic default; settings show named Baymax characters.
- Legacy voice preferences migrate without losing other settings.
- Tool state and queues remain bounded; cancellation aborts local work and suppresses late results.
- Input/output transcript offsets remain on their respective audio clocks. Missing offsets require an explicit fallback.
- Narration waits for generation boundaries. Background updates do not accidentally trigger speech.
- Connection expiration uses bounded resumption or a visible controlled end. Never replay completed tool side effects.

## Implementation sequence

1. Add Gemini protocol translation behind the API relay, preserving the desktop wire contract.
2. Add narrow core interruption/cancellation events and Gemini defaults/telemetry; remove GPT-specific prompt tokens.
3. Update shared voice catalog, Rust migration, settings labels, and matching Gemini previews.
4. Load the existing `GOOGLE_GEMINI_API_KEY` server-side and document deployment settings.
5. Inspect every diff, run focused regressions and scoped static checks, verify provider setup/audio/tools, and render the actual settings component.

## Verification scope

Only tests for new or modified files, plus scoped static/diff checks. The user explicitly requested no complete test suite. Reliability fixes require fail-before-fix evidence. Provider access and physical audio QA are reported separately from mocked tests.

## Sources checked 2026-11-14

- https://aistudio.google.com/docs/live-api/capabilities
- https://aistudio.google.com/docs/live-api/tools
- https://aistudio.google.com/docs/live-api/session-management
- https://aistudio.google.com/api-reference/live
- https://ai.google.dev/gemini-api/docs/speech-generation

## Implementation and verification

Implemented on `gemini-live-integration` in an isolated checkout based on `01b53881`.
The original checkout's unrelated changes were not moved or modified.

- The API selects Gemini explicitly and reads the existing `GOOGLE_GEMINI_API_KEY`, with `GEMINI_API_KEY` and `GOOGLE_API_KEY` aliases. Docker Compose forwards the server-only variables.
- The desktop retains its normalized audio/tool contract. New interruption, cancellation, and terminal-close handling retire queued speech and late tool results.
- Resume preserves ordered pending audio and mute boundaries within fixed byte/item limits. Tool responses retain correlation until sent, and pending calls are retired without replaying side effects.
- Preview uses the same Gemini Live model and voices, returning bounded WAV samples with cancellation-aware request sharing and caching.
- Character names are Baymax, Baymax Juno, Nova, Orbit, Knox, Bolt, Pip, Atlas, Ember, and Halo. Every variant speaks as Baymax.

Focused verification passed: new Gemini relay/preview tests with Go race detection; configuration tests; affected core runtime, tool, usage, identity, and settings tests; core TypeScript; scoped lint; Rust model/file tests and formatting; generated protocol check; API compilation; Compose configuration; and diff checks. Reliability regressions were demonstrated failing before their fixes.

The real-provider relay smoke passed in 4.57 seconds: synthetic 24 kHz PCM command, input transcript, `open({screen:"voice_settings"})`, simulated tool answer, spoken PCM output, and clean close. No physical microphone or speaker was used. The user approved sending the actual tool schemas and voice instructions for this verification.

The actual production voice picker was rendered with local representative data and checked before and after selecting Ember. Temporary preview files and processes were removed.

## Remaining validation limits

- Full repository suites and the complete Tauri binary were not run, following the user's request for focused tests.
- Physical microphone/speaker quality and a real long-session provider expiry remain untested. Resumption is covered by deterministic fake-provider tests.
- Live `wordTimestamp` was rejected by the provider. Output transcript offsets were absent in the smoke test, so PCM-derived fallback timing remains approximate.
- Silent background context is retained within a bounded queue and delivered with the next narration prompt, avoiding an unintended spoken reply.
