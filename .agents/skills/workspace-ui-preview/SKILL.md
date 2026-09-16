---
name: workspace-ui-preview
description: Render a local UI component with realistic dummy data and capture actual screenshots for user-facing visual QA. Use for UI changes when the user asks to see how a feature looks, including interactive states.
metadata:
  short-description: Render real UI previews and screenshots
---

# Workspace UI Preview

Use this skill when a user needs to see a UI change as an actual rendered image, especially when a component is difficult to reach from the normal application flow or needs controlled representative data.

The output is a local browser rendering of the real application component, not an illustration, design mockup, DOM reconstruction, or hand-drawn substitute.
It should demonstrate the actual visual hierarchy, wrapping, current design system, and requested interaction state.

Do not use this skill for a generic website screenshot, production browser automation, or a request that needs an AI-generated image rather than the product UI.

## Required outcome

Before declaring visual QA complete, provide all of the following:

1. A temporary local preview that imports the real component and the application's real styles.
2. Representative, type-correct dummy data that exercises the exact state under review.
3. A captured screenshot for each decision-relevant state, such as default and collapsed, empty and populated, or light and dark.
4. A visual inspection of each capture before delivery.
5. An actual image attachment in the user-facing response, rather than only a path or a Markdown link.
6. Cleanup of temporary preview source and of only the server started for the preview.

Keep the saved screenshot artifacts when the repository has a conventional visual-QA location or when the user asks to retain them.

## First decide what must be shown

Read the relevant component, its input types, and the application style entry before creating any preview code.
Identify the smallest set of states that answers the person's question.

For a review-finding card, this normally means:

- a populated default card with two corroborating reviewers, actual body copy, and a source action;
- all special content the user asked to judge, such as evidence, suggested code, severity, attribution, or an error;
- a second capture after using the card-level expand or collapse control.

Do not pad a preview with unrelated navigation or fake surrounding product screens.
The immediate context must be sufficient to judge width, density, contrast, and hierarchy.

For a multi-state component, write the target state list in the task plan before implementation.
Do not silently choose a favorable state and call it representative.

## Use real components and real styling

Create a disposable browser entry under the front-end source root, for example `ui/<feature>-preview/` or `src/<feature>-preview/`.
Follow the current repository's dev-server conventions rather than assuming its Vite, Next, or other structure.

The entry must:

- import the application's normal global stylesheet and any design-system reset that the normal application imports;
- render the production component directly, supplying its public props or the closest existing composition boundary;
- use the real local code-editor, syntax-highlighting, icon, and design-system modules when the component does;
- make only the smallest surrounding shell needed to establish the intended width and card placement;
- use existing tokens and components, never preview-only raw visual values to make the screenshot look better;
- keep the preview local and unauthenticated, with no production API calls, tracking, or remote data.

It is acceptable to reconstruct a tiny non-interactive parent shell when the production parent is private or requires native IPC.
Do not duplicate or rewrite the component being evaluated.
If a visual defect appears in the preview, fix the product component, not the preview-only shell.

Avoid adding a temporary preview page to the production build input map unless the repository explicitly supports preview routes.
Development servers commonly serve an HTML entry that is not part of their production entry list.

## Build realistic dummy data

Derive dummy objects from the real TypeScript, Rust, API, or state-store type definitions.
Do not use `as any`, partial objects that bypass behavior, or strings that make the component take an unrealistic fallback path.

Dummy data should be deliberately small but believable:

- use a real-looking relative path and a narrow line range for code findings;
- include recognisable but fictional harness and model names only when those are visible in the product;
- use one concrete engineering failure, one consequence, a minimal source excerpt, a minimal suggested change, and a focused verification step when those sections exist;
- make duplicate reports similar enough to exercise actual grouping logic, while retaining their own wording and attribution;
- include long enough sentences, paths, and code lines to exercise wrapping and truncation;
- avoid secrets, customer names, copied repository content, access tokens, and live user data.

Use locally declared constants for repeated bodies rather than accidentally making two reports differ because of a copy error.
For an interactive preview, wire controls to the real component state whenever possible.
Never replace an interaction with a static “collapsed-looking” duplicate if the actual component can be clicked.

Read [the detailed local-preview recipe](references/local-ui-preview-recipe.md) before implementing a temporary React or Vite preview, using the fallback guidance that matches the repository.

## Render and inspect

Start only the local server needed for the preview.
If it needs elevated local-network or IPC permission, request it with an explanation that it is a localhost-only visual capture.
Do not reuse or stop a server you did not start unless the user directs it.

When a Computer Use skill is available, read that skill in full first and use its required interaction method.
For browser interactions:

1. Get fresh browser state before acting.
2. Navigate only to the localhost preview URL.
3. Get fresh state after navigation and after every click.
4. Use accessible element identity when possible.
5. Capture the default state before changing it.
6. Activate each requested control through the real UI, then capture the resulting state.

Do not reuse an old accessibility element index after the UI has changed.
Do not claim an interaction worked only because a click command returned without error - verify the visible state and accessible label, such as `Show less` changing to `Show details` and `aria-expanded` changing state.

Inspect the final image, not only accessibility text.
At minimum check text size and contrast, hierarchy, wrapped content, truncation, borders, spacing, visible source actions, code-editor sizing, and whether the requested interaction is visually comprehensible.

If the full-screen capture makes the reviewed UI too small to assess, create a faithful crop that includes the component's nearby context and all relevant controls.
Do not crop out evidence of overflow, empty space, a disabled state, or a missing action.

## Preserve evidence and clean up

Save each approved capture in the repository's normal visual-QA directory when one exists, otherwise use the user-approved artifact location.
Use names that identify the feature and state, for example:

```text
workspace-review-readable-expanded.png
workspace-review-readable-collapsed.png
```

Record in the feature's verification log, when one exists, that the image was rendered from the real component, the dummy scenario used, and the relevant interactive state.

After capture:

- stop the exact local server process started for the preview;
- remove only the temporary preview entry and files created for it;
- retain the approved screenshot artifact and normal product changes;
- confirm that no temporary route, preview fixture, or production build configuration remains unintentionally.

Use the repository's required editing method to remove temporary source rather than broad deletion commands.

## Deliver the result clearly

Attach the final image directly in the response with the image-capable tool available in the environment.
If there are two meaningful states, attach both and label them in nearby prose as expanded/default and collapsed/alternate.

State in one sentence that the image uses representative dummy data and a real local component rendering.
Then summarize the visible design decision, the interaction that was verified, and any validation that could not run.
Never say “screenshot attached” when the only output is a file link.

## Non-negotiable safeguards

- Never add a preview route, dummy fixture, or visual override to the shipping product merely to obtain a screenshot.
- Never transmit repository source, dummy data, or screenshots to an external service to create the preview.
- Never use a screenshot of static HTML as proof of a React, native, or product component that was not actually rendered.
- Never expose sensitive data in the capture. Redact or replace it in dummy data before the browser renders it.
- Never modify user-owned browser tabs, authenticated sessions, repository data, or application settings for a local visual capture.
- Never report a preview as native desktop QA. Call it a local browser rendering unless it was captured through the actual native application.
