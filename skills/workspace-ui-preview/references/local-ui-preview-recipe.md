# Local UI Preview Recipe

Read this reference when using `$workspace-ui-preview` to render a temporary local React, Vite, or similar front-end preview.
It supplies a concrete workflow while leaving framework and repository specifics to the current project.

## 1. Discover the valid integration point

First inspect the current front-end package and answer these questions from source:

| Question | Why it matters |
|---|---|
| Where is the front-end root? | A preview outside the root may not be served or scanned for styles. |
| Which file imports the global style entry? | The preview needs the same tokens, font setup, and design-system bridge. |
| Is the app multi-page or route-based? | This determines whether a temporary HTML page or a temporary application route is appropriate. |
| What real component owns the visual behavior? | Rendering a parent approximation hides the thing that needs review. |
| What types and state machine shape its props? | Type-correct fixtures exercise the real behavior instead of fallback UI. |
| Which server command, port, and host are already reserved? | A conflicting preview server can disrupt another developer's work. |

For a typical Vite app whose root is `ui`, a preview directory shaped like this is enough during development:

```text
ui/
  review-preview/
    index.html
    main.tsx
  styles/
    index.css
  console/
    review/
      ReviewFindingContent.tsx
```

`main.tsx` imports `../styles/index.css`, renders the target component into `#root`, and is visited at `/review-preview/`.
The preview does not need to appear in `rollupOptions.input` unless the project has a documented shipping-preview mechanism.

For a route-based app, prefer a temporary development-only route only when its router has a safe, established local development convention.
Otherwise create an HTML entry or story-like preview that avoids changing the production router.

## 2. Compose a thin, accurate preview shell

The shell establishes context, not a new design:

```text
browser viewport
  |
  +-- application background and global styles
        |
        +-- constrained width matching the real panel or content column
              |
              +-- existing target component
                    |
                    +-- type-correct local props and interaction callbacks
```

Use the same width constraints as the product surface when the purpose is to judge a narrow side panel, card, or mobile layout.
It is fine to include a quiet text label above the component that states the scenario, but it must not compete with or conceal the UI under review.

Do not use preview-only padding, type scale, colors, or a different font to compensate for a component that looks wrong.
That only produces a flattering screenshot and hides the product defect.

## 3. Choose data that proves the behavior

Start with the minimal state that makes the component complete, then extend it only for the requested visual question.

For a consensus review card, this data flow is a good model:

```text
two stored raw reviewer comments
  |
  +-- same file path
  +-- overlapping complete line ranges
  +-- similar title and body wording
  |
  v
actual grouping projection
  |
  v
one group with every intact report
  |
  v
actual finding component
  |
  +-- default: full attributed reports
  +-- click toggle: retained severity, count, title, source action
```

Use two independent but plausibly overlapping reports, not clones.
Make one slightly briefer so the actual attribution and report separator can be judged.

If the production component takes a group directly, use the actual group type and build the group exactly as production logic expects.
If it takes raw reports, call the actual grouping helper instead of manufacturing a group that skips its matching logic.

Include a realistic amount of text:

- A title should be long enough to wrap once at the intended width.
- A path should be long enough to show the real truncation or monospaced treatment.
- A prose body should be one or two compact paragraphs if the product asks reviewers for that format.
- Code should use the real language fence and a 3-8 line example if the production prompt has that bound.
- One second report should prove that consensus does not throw away a reviewer's unique explanation.

Do not create fabricated “success” copy that sidesteps error, loading, truncation, or long-line states when one of those is the subject of the change.
Add a separate preview state for that case.

## 4. Handle code and rich content safely

If the component renders model or user-generated content, previews must preserve the production safety boundary.
Pass it as the real type of plain text or structured content.
Do not render it with HTML injection, Markdown plugins, or a hand-written unsafe substitute to make a screenshot quickly.

For code editors:

- mount the same read-only editor component and worker configuration as the application;
- include the real language label and line numbering when those are product behavior;
- give the container a realistic constrained width;
- inspect code line clipping, editor height, line-number alignment, syntax color contrast, and horizontal overflow;
- include both source evidence and suggested replacement only when the component is intended to support both.

## 5. Start a local preview safely

Before starting a server, inspect for existing local server processes and package instructions.
If the configured port is occupied, do not terminate its owner.
Use the repository's documented alternative port or ask for direction when the new server would require a nontrivial configuration change.

When starting the preview server:

```text
local package command
  |
  +-- bind to loopback only when possible
  +-- wait for the tool to report readiness
  +-- navigate the browser to localhost preview path
```

Treat the server output as evidence that a browser can be opened, not evidence that the component rendered.

## 6. Capture interaction states through the browser

Use the available local browser-control capability.
When the environment provides a Computer Use skill, follow its required bootstrap and state-refresh process exactly.

The interaction loop must look like this:

```text
get fresh browser state
  |
  v
identify accessible control in current tree
  |
  v
invoke one action
  |
  v
get fresh browser state again
  |
  +-- expected visible + accessible state? -- no --> diagnose and fix
  |
  `-- yes --> capture screenshot and inspect it
```

For a toggle, verify both the text and semantics where available:

```text
expanded
  [Show less]  aria-expanded=true
       |
       | click real control
       v
collapsed
  [Show details]  aria-expanded=false
```

Take the default-state screenshot before activating a control.
Then take a screenshot after the requested state transition.

If a control would navigate away or invoke a destructive product action, do not exercise that action merely for a screenshot.
Render the row and verify its presence instead.

## 7. Inspect, crop, and retain the right evidence

Full-window images are helpful for proving local-browser context, but cards and text can become too small to evaluate.
For the final user-facing image, keep a full capture if useful and make a crop when it improves readability.

An acceptable crop:

- retains the contextual heading and the entire target card;
- includes the control whose state is being demonstrated;
- includes the source action or other relevant bottom boundary;
- does not trim text, code, focus state, overflow, or a necessary divider;
- is the original capture cropped, not a visually recreated mockup.

Store the inspected artifact in a clearly named QA directory.
Use one state per file unless a composed image is needed to compare a relationship that cannot be understood otherwise.

Suggested filename scheme:

```text
<feature>-<scenario>-<state>.png
workspace-review-consensus-expanded.png
workspace-review-consensus-collapsed.png
```

## 8. Cleanup checklist

Before handing off, perform this exact audit:

- [ ] Screenshot artifact exists at the intended QA location.
- [ ] Each temporary `index.html`, entry module, route, fixture, and preview directory is removed.
- [ ] The server started for the preview is stopped.
- [ ] No other developer's server or browser session was stopped or modified.
- [ ] Production build configuration contains no temporary preview page.
- [ ] The preview did not add real network calls, credentials, secrets, or third-party data.
- [ ] The final response embeds the image rather than merely linking to it.

## 9. Final handoff format

Be concise but provide the decision-relevant information:

```text
Implemented: <visible UI change>.

The attached captures are a real local rendering of <component> with representative dummy data:
- Expanded: <what the user can now read or do>.
- Collapsed: <what remains visible and how it restores>.

Validated: <focused tests / build / visual states>.
Blocked: <only real blockers, if any>.
```

The actual image attachment is mandatory.
Do not replace it with `See screenshot at ...`.
