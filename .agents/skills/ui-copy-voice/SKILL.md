---
name: ui-copy-voice
description: Writing rules for all user-facing text in Exec desktop UI - labels, empty states, errors, confirmations, tooltips. Use whenever you write or edit any visible string.
---

# Copy and Voice

Full policy: `docs/architecture/error-ux.md`.

## Hard rules

- Never use the em dash. Use a plain `-`.
- Never use the middle dot (`·`) or drawn dots as separators or markers. Join inline meta with a plain `-` (`Draft - 720p`), or lay parts out with gaps and alignment. Timelines and lists use hairline rows, not dot-and-line graphs.
- Never use these words in user-facing copy: sidecar, local service, handshake, transport, rejected, bridge.
- Product is **Exec**, the surface is **Exec Console**, the audio engine is **exec-audiod** (never user-facing).
- No exclamation marks, no emoji, no "Oops".

## Style

- Sentence case everywhere, except proper nouns and product nouns the app capitalizes (Loop, Run, Plan).
- Short. A label is 1-3 words. A description is one sentence.
- Say what the thing is or does, not how the system works.
- Buttons are verbs: `Delete Loop`, `Create a bot`, `Keep as draft`. Cancel pairs use `Cancel` or a specific safe verb (`Keep`).
- Status pills are states, never verbs: `Working`, `Done`, `Failed`.

## Errors

Pattern: what happened, what is still safe, what to do.

- Title: `Couldn't load plans.`
- Description: `Showing the last known plans.`
- Action: `Try again`.
- Never show raw error strings, codes, stack traces, or IPC names to the user.
- An action that fails gives `That didn't work. Try again.` unless a specific `failureMessage` exists.

## Empty states

Say what will appear here and how to start.
`No Loop matches these filters.`
`Nothing to configure yet.` in a settings row.
A feature that does not exist yet is a plain statement, never a disabled control.

## Confirmations

Title is the question: `Delete this Loop?`.
Description states the consequence and what is kept: `Existing Run records and reports will be kept.`
Primary label repeats the action, `Delete Loop`.

## Tooltips

Repeat the accessible label for icon-only controls.
Do not add a tooltip that only restates visible text.

## Numbers and time

Use `tabular-nums`.
Times come from the feature's formatters (`formatClock`, `formatElapsed`, `shortAgo`), not ad hoc `toLocaleString` in components.
