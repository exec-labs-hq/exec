---
name: ui-code-block
description: Code, diff, and tool-payload display in Exec desktop UI using ReadOnlyCodeBlock and transcript payload blocks. Use when showing code, commands, JSON, or output.
---

# Code and Payload Blocks

## ReadOnlyCodeBlock

`components/code/ReadOnlyCodeBlock.tsx`: `code`, `language`, `label`, `onCopy`.

- Frame: `w-full min-w-0 max-w-full overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline`.
- Header: `flex items-center justify-between border-b border-border px-3 py-2` with language label and a copy action.
- Copy feedback: idle, copied (1.5s), failed. Timers are cleared on unmount and guarded by a live ref.
- Body scrolls inside the block. Never grows the page.

## Transcript payloads

`ToolPayloadCodeBlock`, `ToolPayloadSection`, `ThreadCodeArtifact`.
Dense output uses `type-mono` (10.5px mono), `type-transcript` for readable content.
Input, Output, and Result headers are reading surfaces: no hover wash.

## Diffs

Patch lines render from `source-control/model/patch-lines.ts`.
Added `text-success`, removed `text-danger`, context `text-muted-foreground`.

## Heavy engines

Monaco, xterm, pdf.js, mermaid, and katex load lazily (`ui-loading`).

## Rules

- Monospace via tokens, never a hardcoded font stack.
- Copy is a button with an accessible name and feedback.
- Bound the size. Truncate huge payloads with an explicit "open full output" action.
- Never render untrusted HTML. Code is text.
- Wrap long lines or scroll horizontally. Never clip silently.
