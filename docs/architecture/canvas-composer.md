# Canvas composer routing

The Console dock sends a focused Canvas instruction through the ordinary chat
session. The review repairs preserve this existing behavior, as requested on
2026-10-13. Earlier S12 planning described a separate scoped Canvas destination;
that route is not wired into the dock.

`useConsoleCanvasComposer` adds a Canvas context item containing its project id,
selection, placement and image model. It does not choose a harness session.
`ConsoleComposerRegion` preserves the chat's agent/model and saves an unsaved
Canvas before sending. A save failure leaves the message unsent. Typed prompts
and voice delivery use the same chat lifecycle. Canvas focus alone never
launches a private scoped session or replaces the chat picker.

The daemon authorizes conversation `canvas_*` calls against the retained call,
account, owned worktree, project and run. Canvas context is information for the
agent, not an authorization grant. Native project and tool admission remain
authoritative even when the renderer holds stale context.

The native scoped Canvas session API remains supported separately. Its grants,
settlement, retirement and confirmed-run undo follow the scoped contracts.
`useConsoleCanvasAgent` retains that lifecycle owner and recovery surface; its
`start` method has no dock caller. Do not infer scoped-run progress or Undo-run
support from an ordinary chat turn. Removing the scoped API requires a separate
deprecation decision across its native, harness and host consumers.

The status selector reflects live scoped work when present and otherwise keeps
the existing document-first idle precedence. It does not route submissions.
The unused Canvas-target status preference has been removed to make that
distinction explicit.

Regression coverage is in `canvas-composer-region.test.tsx`,
`canvas-chat-routing.test.tsx`, `canvas-focused-chat-session.test.tsx` and the
native Conversation-principal authorization tests. These prove the current
routing and authority boundaries; they do not substitute for a live vendor
Canvas tool turn.
