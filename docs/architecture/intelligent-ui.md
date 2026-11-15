# Intelligent UI

An agent can answer with an interactive view instead of prose: sliders, choices, stats, tables and charts that react without another model call.
The view is written as a fenced block with the language `exec-ui` inside the assistant reply.

## How it works

1. **Guidance.** `packages/core/src/harness-host/mcp/intelligentUiInstructions.ts` teaches the language.
   It rides in `browserToolDeveloperInstructions` alongside the interactive `exec` MCP tools, so tool-enabled Codex, Claude, Pi, OpenCode and ACP chat sessions receive it, while tool-less sessions (such as read-only Project Plan Mode, canvas-only sessions, and background memory workers) omit it intentionally.
2. **Splitting.** `ThreadAssistantMessage` splits a reply into prose and `exec-ui` blocks (`model/segments.ts`).
   A block still being written has no closing fence and is drawn as far as it has arrived.
3. **Parsing.** `model/markup-parse.ts` reads the markup and `model/expression-parse.ts` reads `{expressions}`.
   Both are written for half-finished input: a cut-off tag or brace is dropped, open elements stay open, nothing throws.
4. **Resolving.** `model/resolve.ts` checks every element against `model/catalog.ts`, settles `{@let}`, `{#if}`, `{#each}` and expressions, and returns plain checked elements.
5. **Drawing.** `components/` maps each checked element to a token-styled component.
   Inputs write to view state through one context, and nothing else holds state.

## Why there is no code execution

The view language is declarative.
Expressions are parsed by a small hand-written parser and evaluated over JSON-shaped values with a fixed list of pure functions.
There is no `eval`, no `new Function`, no loops or recursion, no way to reach globals or prototypes, and no network.
Work is linear in the size of the source, and sizes are capped: source, expression length, nesting, elements, list items.
An error in one expression drops that one element and is reported as a diagnostic.
Because nothing runs as code, no iframe or worker sandbox is needed.

## Actions

Only a click runs an action, and only these exist:

- `send` sends text the view wrote as the person's next message, through the composer's submit request (`keepDraft`, so a half-written draft is never replaced).
- `copy` writes text to the clipboard.
- `open` opens an http or https address.

## State

`{@state name = value}` declares state that an input binds to.
What the person changes is kept by turn and item id (`model/state-store.ts`, bounded), so it survives tab switches and a streaming reply settling.
It is not persisted across an app restart.

## Lessons

A lesson is an interactive view that teaches: `<lesson>` holds `<scene say="...">` elements, and each scene holds any view.
It replaces the old voice-drawn board.
A lesson in a typed chat is a stepper the person moves through.
A lesson written for a spoken request is also spoken, one sentence per scene, and each scene appears when its sentence is heard.

- **Elements for teaching.** `steps` and `flow` show a sequence, `graph` shows how things relate, and `reveal` hides an answer until asked.
  `graph` places its own nodes (`model/graph-layout.ts`): nodes are ranked by the longest path from a source, ordered within each rank by their neighbours, and an edge that skips a rank is routed through a slot reserved in each rank it crosses.
  The agent never writes a coordinate, and the same graph always lands in the same place.
- **One clock.** `LessonConductor` (`runtime/lesson-conductor.ts`) is the only thing that decides which scene is shown while the voice speaks.
  It asks for a sentence, waits until the voice reports it audible, shows the scene, and asks for the next sentence while the current one is heard.
  Views hold no timers.
- **Spoken only for a spoken request.** `LessonVoice` (`runtime/lesson-voice.ts`) gives a conductor to a lesson only while a spoken request is being worked on in its conversation.
  A conductor is keyed by the lesson, not by the view, so a transcript row that unmounts neither restarts the lesson nor silences it.
- **Only finished scenes are spoken.** The parser marks an element `closed` once its end is written, so a scene still streaming in is never narrated half-written.
- **Opening the app.** When the agent's reply first holds a lesson, the voice side brings the Console forward on that conversation.
  Spoken requests that are not lessons stay in the background as before.
- **Taking over.** Back and Next stop the voice, because the picture would no longer match what is being said.
  Escape, the pill's stop and the call ending stop it too.

## Changing the language



The guidance in core and the catalog, builtins and parser here must stay in step.
`__tests__/agent-instructions.test.ts` fails when the example stops drawing, when the guidance names an element or function that does not exist, or when an element is not named.
