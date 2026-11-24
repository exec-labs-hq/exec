---
name: ui-transcript-thread
description: Chat transcript and harness thread UI in Exec desktop - Thread* primitives, tool-call rows, approval requests, loading and error cards. Use when touching the conversation center pane.
---

# Transcript and Thread

Components: `features/conversations/transcript/components/`.
Contract doc: `docs/architecture/design-system.md` (Thread Transcript Primitives).

| Component | Use | Constraint |
|---|---|---|
| `ThreadLoadingIndicator` | Accepted work, no event yet | Pixel grid is decorative. Label and elapsed time are readable text. |
| `ThreadActivityTrace` | Tool progress and task state | Compact inline trace, never a card per row. Header button with status dot, label, count, rotating chevron. |
| `ThreadAssistantMessage` | Visible assistant output | Never hidden reasoning or internal prompts. |
| `ThreadReasoning` | Visible reasoning supplied by a harness | Quiet, collapsed by default. |
| `ThreadApprovalRequest` | One focused decision | Only supplied actions and explicit submit. |
| `ThreadQuestionRequest` | Question to the user | Same rules as approval. |
| `ThreadCodeArtifact` | Bounded code | Mono, copy action, scrolling body. |
| `ThreadErrorCard` | Turn failure | `ui-error-notice` copy rules. |
| `ToolCallRow` | One tool call | One `h-7` line with tool and target, collapsed by default (failures too), payloads on demand. |
| `TaskCompletionSummary`, `TaskDelimiter` | Turn boundaries | |

## Rules

- All thread primitives use semantic color, radius, shadow, typography, and duration tokens only. No local palette, no duplicated light and dark rules.
- Components never import adapter, IPC, process, or vendor SDK code. Adapters map structured events to these components.
- Reading surfaces (tool headers, Input, Output, Thought, Result) get no hover wash. Keep disclosure controls and focus rings.
- A row that can open is a `button`. One with nothing to reveal is plain text, not a dead control.
- `aria-expanded` is set only where that control is the row's disclosure.
- Activity timeline uses `timeline: 'continue' | 'end'` for grouped calls.
- Status dot tones come from `THREAD_ACTIVITY_STATUS` in `model/thread-primitives.ts`.
- Scroll behavior is owned by `TranscriptViewport`. Do not add scroll handlers elsewhere (see `docs/transcript-stream-scroll-rca.md`).
- Stream updates must not remount long lists. Key by stable ids.
