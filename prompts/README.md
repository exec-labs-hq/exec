# Vox Prompt Workspace

This folder is the root prompt workspace for Vox. Prompt contracts live here so
core, desktop, sidecars, and future workers share one vocabulary instead of
hardcoding separate system prompts in package-local modules.

The repo root is intentionally not an npm package, so runtime packages should
use package-local adapters to consume these files. For the TypeScript core, that
adapter is `packages/core/src/prompts/index.ts`. The adapter can read these
templates in a checkout and falls back to embedded defaults in packaged builds.

## Roles

- `roles/brain-worker.md`: deep coding agent prompt used by the flagship worker.
- `roles/narration-system.md`: replay/eval-only faithful narration prompt.
- `roles/live-host-runtime.md`: model-authored Live Host speech/control frame prompt.
- `roles/live-host-runtime-user.md`: runtime state/event/user prompt for one host frame.
- `roles/speech-formatter.md`: future TTS-facing speech rewrite prompt.
- `roles/background-worker-task.md`: deep worker task prompt.
- `roles/speech-format-user.md`: event-to-speech user prompt.
- `roles/compaction.md`: future conversation summary prompt.
- `fragments/`: small reusable prompt fragments for replay narration prompts,
  permission prompts, memory context, skill catalogs, and verbosity guidance.

## Policies

- `policies/voice-response.md`: short spoken response and screen/detail split.
- `policies/safety.md`: confirmation and verified-claim rules.

## Rules

- Keep role prompts focused on behavior, not implementation details.
- Dense code, logs, diffs, and lists belong on screen, not in speech.
- Do not put provider secrets or environment-specific values in prompt files.
- Dynamic data such as `cwd`, skills, memory, tasks, and permissions is injected
  by the package-local prompt adapter.
