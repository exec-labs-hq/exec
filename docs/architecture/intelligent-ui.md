# Intelligent UI

An agent can answer with an interactive view instead of prose: sliders, choices, stats, tables and charts that react without another model call.
The view is written as a fenced block with the language `exec-ui` inside the assistant reply.

## How it works

1. **Guidance.** `packages/core/src/harness-host/mcp/intelligentUiInstructions.ts` teaches the language.
   It rides in `browserToolDeveloperInstructions` alongside the interactive `exec` MCP tools, so tool-enabled Codex, Claude, Pi, OpenCode and ACP chat sessions receive it. Project Plan Mode omits the interactive tools while drafting. When the person explicitly approves a valid plan in its chat, Exec reattaches that conversation with its normal project tools. Canvas-only sessions and background memory workers omit the guidance.
2. **Splitting.** `ThreadAssistantMessage` splits a reply into prose and `exec-ui` blocks (`packages/core/src/exec-ui/segments.ts`, imported as `@exec-core/exec-ui`).
   A block still being written has no closing fence and is drawn as far as it has arrived.
3. **Parsing.** `packages/core/src/exec-ui/markup-parse.ts` reads the markup and `expression-parse.ts` reads `{expressions}`.
   Both are written for half-finished input: a cut-off tag or brace is dropped, open elements stay open, nothing throws.
4. **Resolving.** `packages/core/src/exec-ui/resolve.ts` checks every element against `catalog.ts`, settles `{@let}`, `{#if}`, `{#each}` and expressions, and returns plain checked elements.
5. **Drawing.** `components/` maps each checked element to a token-styled component.
   Inputs write to view state through one context, and nothing else holds state.
6. **Checking.** Agents may call the read-only `lesson_check` MCP tool (`crates/exec-daemon/src/mcp/exec_ui.rs` -> `packages/core/src/exec-ui/check.ts`) to check an `exec-ui` view or lesson for tag, expression, data, graph, or scene diagnostics before replying.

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

A lesson is for a person who asks to be taught or walked through a topic with several steps.
Every other question, including yes or no questions, facts, comparisons and follow-ups, gets a plain answer of one to three sentences, and the agent offers a lesson in its closing sentence when one would help.
This rule lives in the agent guidance (`intelligentUiInstructions.ts`) and in the spoken-request brief (`voice/model/brief.ts`), which are tested together.
An agent in a terminal cannot draw a lesson, so it gets a separate brief with no lesson wording.

- **Elements for teaching.** `steps` and `flow` show a sequence, `graph` shows how things relate, and `reveal` hides an answer until asked.
  `graph` places its own nodes (`packages/core/src/exec-ui/graph-layout.ts`): nodes are ranked by the longest path from a source, ordered within each rank by their neighbours, and an edge that skips a rank is routed through a slot reserved in each rank it crosses.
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



Both the guidance (`packages/core/src/harness-host/mcp/intelligentUiInstructions.ts`) and the pure `exec-ui` language (`packages/core/src/exec-ui/`) live in `packages/core`, while React components and voice conductors live in `apps/desktop/ui/features/intelligent-ui/`.
`packages/core/test/execUiBoundary.test.ts` and `__tests__/agent-instructions.test.ts` fail when the example stops drawing, when the guidance names an element or function that does not exist, when an element is not named, or when `src/exec-ui/` imports host or UI dependencies.
