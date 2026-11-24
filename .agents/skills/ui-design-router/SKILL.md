---
name: ui-design-router
description: START HERE for any Exec desktop UI work (new screen, component, restyle, visual bug, review). Maps what you are building to the exact ui-* skill to read, lists the invariants that apply to every surface, and gives the pre-ship checklist.
---

# UI Design Router

Read this first for any change under `apps/desktop/ui/`.
Then read only the `ui-*` skills the table points to.
Each skill names the canonical component, its exact classes, and the forbidden alternatives.

## Direction

Exec UI is sleek, compact, quiet, and token-driven.
Small type, tight spacing, hairline borders, quiet surfaces, lightweight controls.
Dense data is rows edge to edge, never a card per row.
Reuse a shared component before writing markup.
If none fits, extend the shared one or add a token first.

## What are you building?

| Building | Read |
|---|---|
| Any color, surface, text color, theme | `ui-tokens-color` |
| Corners, borders, shadows, depth | `ui-radius-elevation` |
| Any text size, weight, label, mono text | `ui-typography` |
| Padding, gaps, control heights, widths | `ui-spacing-density` |
| Hover, focus, transitions, animation | `ui-motion-interaction` |
| An icon, glyph, or logo | `ui-icons` |
| Anything interactive (keyboard, aria, focus) | `ui-accessibility` |
| Any user-facing sentence, label, error text | `ui-copy-voice` |
| Anything that floats or overlays (z-index) | `ui-layers-z-index` |
| Button, link-button, icon-only button | `ui-button`, `ui-icon-button` |
| Text field, textarea, search | `ui-text-input` |
| Dropdown select, picker | `ui-select` |
| Switch, checkbox, radio | `ui-toggle-checkbox` |
| 2-3 choice switcher, view mode | `ui-segmented-control` |
| Underlined view tabs, tab strip | `ui-tabs` |
| Status pill, count badge, meta chip, token | `ui-badge-pill` |
| Hover hint | `ui-tooltip` |
| Anchored panel under a trigger | `ui-popover` |
| Action menu, context menu | `ui-menu` |
| User, bot, or brand avatar | `ui-avatar` |
| A bordered group, panel, tile, project card | `ui-card` |
| A list of rows, an index, a feed | `ui-list-row` |
| Tabular data with columns | `ui-table` |
| Collapsible section | `ui-disclosure` |
| Page title, section heading, back link | `ui-page-header` |
| Label plus value facts | `ui-key-value-facts` |
| Right-hand slide-over | `ui-drawer` |
| Form or info dialog | `ui-modal` |
| Confirm a destructive or irreversible action | `ui-confirm-dialog` |
| Full page, columns, scroll regions | `ui-page-layout` |
| Failure the user can act on | `ui-error-notice` |
| Inline status message above content | `ui-banner` |
| Nothing here yet | `ui-empty-state` |
| Waiting for data | `ui-loading` |
| Transient confirmation | `ui-toast` |
| Code, diff, tool payload | `ui-code-block` |
| Settings page content | `ui-settings-page` |
| Chat transcript, tool calls | `ui-transcript-thread` |
| Loops screens | `ui-loops-surfaces` |
| Git, changes, pull requests | `ui-source-control-surfaces` |
| Sidebar, tabs, panes, title bar | `ui-workspace-shell` |
| Clerk account or sign-in UI | `ui-clerk-auth` |
| Finishing any UI change | `ui-ship-checklist` |

## Invariants for every surface

1. No raw hex, `rgba()`, arbitrary shadow, or arbitrary radius. Use tokens (`ui-tokens-color`, `ui-radius-elevation`).
2. Radius is only `rounded-card`, `rounded-sm`, `rounded-compact-control`, `rounded-pill`, `rounded-full`.
3. Durations are only `duration-(--duration-*)`.
4. Interactive things use `interactive-surface` or `interactive-card`. Reading surfaces get no hover wash.
5. Icons are `Icon` with `size="xsm"` and `color="inherit"` from `components/icons`.
6. Every control is keyboard reachable with a visible focus ring and an accessible name.
7. Copy has no em dash and none of: sidecar, local service, handshake, transport, rejected, bridge.
8. Files stay under 300 lines. Feature layout follows `desktop-architecture`.
9. Check an Astryx component with `npx astryx component <Name> --cwd apps/desktop` before using its props.
10. Light and dark both work because only tokens are used.

## Where the code lives

- Tokens and utilities: `apps/desktop/ui/styles/index.css`, `interaction.css`, `rows.css`, `console.css`.
- Shared components: `apps/desktop/ui/components/`.
- Settings primitives: `apps/desktop/ui/features/settings/primitives/`.
- Skeletons: `apps/desktop/ui/components/skeletons/primitives/`.
- Contract doc: `docs/architecture/design-system.md`.

## Maintaining these skills

When a shared component or token changes, update its skill in the same change.
Skills quote real code.
If a skill and the code disagree, the code wins and the skill must be fixed.
