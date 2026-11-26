---
name: ui-motion-interaction
description: Hover, focus, pressed, and motion rules for Exec desktop UI including interactive-surface, interactive-card, and duration tokens. Use for any transition, hover state, focus ring, animation, or reduced-motion question.
---

# Motion and Interaction Feedback

## Durations

| Class | Value | Use |
|---|---|---|
| `duration-(--duration-fast)` | 120ms | Hover, icon buttons, color changes. |
| `duration-(--duration-medium)` | 180ms | Surface fades, progress bars. |
| `duration-(--duration-wake)` | 220ms | Panels. |
| `duration-(--duration-segment)` | 260ms | Segment and mode switches, drawer exit. |
| `duration-(--duration-dock)` | 320ms | Dock and undock. |

Never `duration-100`, `duration-150`, `duration-200`, `duration-300`.
`prefers-reduced-motion` zeroes the named tokens, so raw values would break that contract.
Animate transform and opacity only. No layout-shifting motion.

## Hover and focus utilities (`styles/interaction.css`)

- `interactive-surface`: neutral buttons, menu items, actionable rows, icon buttons. Adds a neutral foreground wash (6%) on hover and focus-visible. It skips disabled, selected, checked, pressed and current states automatically.
- `interactive-card`: bordered cards and empty states. Fades a neutral foreground gradient underlay and darkens the border (`--border-strong`) on hover, focus-visible, or when a nested control has focus.
- `quiet-scrollbar`: thin scrollbar for compact lists and menus.
- `divide-rows`: hairline between rows (see `ui-list-row`).

Pair with `transition-colors duration-(--duration-fast)` on the element.

## Reading surfaces stay quiet

Hover is always neutral. Never tint hover with `primary` (no purple wash, border or icon). Primary is for the selected state, filled actions and focus rings only.

No hover wash on: tool-call, Input, Output, Thought, Result and detail disclosure headers, section labels, read-only output, nested content inside a card.
Highlight the outer card instead, never nested content.
Reserve hover for buttons, menu items, navigation rows, and whole-row open targets.

## Focus ring

Every interactive element has a visible focus style.
- Buttons and tabs: `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`.
- Rows that fill a group edge to edge: `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`.
- Cards: `focus-visible:ring-1 focus-visible:ring-primary/50`.
- Never `outline-none` without a replacement.

## Selected state

Use `aria-selected`, `aria-pressed`, `aria-current`, or `data-selected="true"` so the utilities skip the wash.
Selected visual: `bg-accent` or `bg-muted` plus `text-foreground`, or `border-primary` for tabs.

## Disabled

`disabled:opacity-45` or `opacity-50`, `disabled:cursor-default` or `cursor-not-allowed`, `disabled:pointer-events-none` on non-button wrappers.

## Hover affordances on rows

A whole-row link shows a trailing chevron that nudges: `transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground`.

## Animation inventory

- `animate-in fade-in zoom-in-95` plus a duration token for small popups.
- `animate-spin` for tiny inline spinners (`size-3 rounded-pill border border-current border-t-transparent`).
- `animate-pulse` for indeterminate progress.
- Drawer: `side-drawer-scrim` and `side-drawer-panel` with `data-state`.
- Zero hidden `requestAnimationFrame` loops and zero idle polling.
