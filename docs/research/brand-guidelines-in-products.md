# How products carry brand guidelines, and what Exec should do

Research for per-canvas and per-video Style.
Date: 2026-11-30.

## How this was gathered

Fetched and read directly:
- Google's DESIGN.md spec and CLI README (`google-labs-code/design.md`).
- The W3C Design Tokens Format Module draft (`designtokens.org`).
- Anthropic's `brand-guidelines` skill (`anthropics/skills`).
- Brandfetch's public Brand API reference.
- Figma's "Guide to variables" help page.

Not fetched, written from general knowledge and marked "unverified": Canva Brand Kit, Adobe Express brand kits, Figma Make guidelines.
Their help pages returned 403 or 404 to a script.
Treat those rows as a hypothesis to confirm before copying any detail.

## What each one does

| Product | What a brand is made of | How an agent or a generator consumes it |
|---|---|---|
| DESIGN.md (Google) | YAML tokens for colors, typography, rounded, spacing, motion and components, plus prose sections for overview, voice and do's and don'ts. | The agent reads one file. Tokens are normative and prose explains why. The CLI lints, diffs and exports to Tailwind and DTCG. |
| W3C Design Tokens (DTCG) | JSON tokens with a `$type` and `$value`, plus composite types such as typography and shadow. | An interchange format between tools. It has no prose and no enforcement. |
| Figma variables | Typed variables (color, number, string) in collections, with modes such as light and dark, published to a team library. | Layers bind to variables, so one edit restyles everything bound to it. |
| Anthropic brand-guidelines skill | A short list of named hex colors, two font families with fallbacks, and rules such as headings at 24pt and above use the heading font. | Instructions plus a script that applies them. There is no picker and no check. |
| Brandfetch | Logos by theme and format, colors typed as `accent`, `brand`, `dark` and `light`, and fonts typed `title` and `body` with an origin. | A lookup by domain, so a brand can be pulled in instead of typed. |
| Canva Brand Kit (unverified) | Logos, colors, fonts, and in newer versions a voice and graphics. | Templates bind to the kit and an organization can lock it. |
| Adobe Express brand kits (unverified) | Logos, colors and fonts, with brand controls that restrict what others can change. | The same shape as Canva. |

## What the evidence says

1. Every system that works for generation splits a brand in two.
   Exact values are structured: colors, fonts, a logo, sizes.
   Judgment is prose: mood, voice, what never to do.
   DESIGN.md says it directly: the tokens give exact values and the prose tells the agent why.
2. Prose alone is the weakest form.
   The Anthropic skill works only because it lists exact hex values and font names in the text.
   Text cannot be validated, picked, previewed or bound to a layer.
3. Structure is what makes checking possible.
   The DESIGN.md linter checks broken references, a missing primary color, a missing font, and text and background pairs under 4.5:1 contrast.
   None of that is possible on a paragraph.
4. Binding is what makes a change stick.
   Figma variables restyle every bound layer on one edit.
   Exec already works this way: motion blocks read `primary`, `accent`, `background`, `text` and `font` from canvas variables.
5. People do not want to type a brand, they want to bring it.
   Brandfetch exists because the usual first step is "use the brand of this website".
6. Locking and organization-wide kits are a team feature.
   They do not apply to a single-user, per-tab Style.

## Where Exec stands

- Both the read and write sides are built and connected through `StyleDialog`.
  `readBrand` reads the Brand variables, the canvas composer adds one brand line to the chat context, and the video timeline and motion blocks read the colors and font through `extractProjectBrand`.
- `StyleDialog` edits both halves of a saved canvas or video style in one modal and saves them atomically:
  - The structured Brand picker calls `writeBrand` to write the project's `Brand` variable collection (`canvas_variables` compatible) in one undo step for four hex colors (`primary`, `accent`, `background`, `text`), one installed font family, and (on Canvas tabs) a selected canvas image layer as the logo.
  - The prose Notes field writes `<folder>/AGENTS.md` via `save_agent_instructions` (up to 8,000 bytes, with `sha256` optimistic concurrency and without creating `CLAUDE.md`) and reaches the agent as bounded untrusted `style` in local `canvas_open` and `video_open` results.
- Canvas tabs also offer `"Fill from a site or image"`, which populates the chat composer with `BRAND_IMPORT_PROMPT` so the agent can read a URL or attached image and set the Brand variables via `canvas_variables` for the person to review.
- `brandWarnings` shows non-blocking advice when `text` on `background` falls below 4.5:1 WCAG AA contrast or when the chosen font family is not installed on the Mac.

## Recommendation

Keep two layers per canvas or video, in one Style dialog.

1. Brand (structured).
   Four colors with a native picker and hex field, one font chosen from installed families, and one logo layer.
   Stored as the existing Brand variables, written with the existing `writeBrand` in one undo step.
   No new store, so motion blocks, the composer line and `canvas_variables` keep working.
2. Notes (prose).
   The text box that exists today, saved as `AGENTS.md` in the folder and delivered as `style` in the open result.
   Mood, voice and rules such as "never use gradients".

Then three smaller pieces, in this order of value:

1. Checks that only warn.
   Flag a color in a video or canvas that is not in the palette, text under 4.5:1 contrast on its background, and a font that is not installed (`font_fallback` already exists).
2. Bring it in.
   The `"Fill from a site or image"` button on Canvas tabs fills the composer prompt so the agent reads the page or file and updates the Brand variables for review.
   This needs no third-party service and keeps the person in control.
3. Export later.
   Writing the same values as a `DESIGN.md` or DTCG file is cheap once the fields exist, and it makes the brand portable to other agents.
   It is not needed for v1.

## Things deliberately not copied

- Team libraries, locks and approval flows: no second person.
- A new brand file format as the source of truth: the variables already do that job and are bound to layers.
- Third-party brand lookup (Brandfetch): a paid dependency and a new data flow, when the agent can read the page.

## Open questions

- Editor (video) projects share the same `Brand` variable collection as canvases (`extractProjectBrand` reads the colors and font for timeline previews and motion blocks), and `StyleDialog` serves both surfaces while hiding the canvas-only Logo layer picker and `"Fill from a site or image"` composer action on video tabs. Whether video projects should later support a standalone image asset as a brand logo remains open.
- Should heading and body fonts be separate fields?
  Brandfetch and DESIGN.md both separate them.
  Exec's `font` is one string today and the render plan carries no font files.
- The three unverified rows above.
