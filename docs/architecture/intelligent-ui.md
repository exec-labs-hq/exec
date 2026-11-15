# Intelligent UI

An agent can answer with an interactive view instead of prose: sliders, choices, stats, tables and charts that react without another model call.
The view is written as a fenced block with the language `exec-ui` inside the assistant reply.

## How it works

1. **Guidance.** `packages/core/src/harness-host/mcp/intelligentUiInstructions.ts` teaches the language.
   It rides in `browserToolDeveloperInstructions`, the one string every vendor adapter already delivers, so Codex, Claude, Pi, OpenCode and the ACP agents all get it.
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

## Changing the language

The guidance in core and the catalog, builtins and parser here must stay in step.
`__tests__/agent-instructions.test.ts` fails when the example stops drawing, when the guidance names an element or function that does not exist, or when an element is not named.
