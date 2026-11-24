---
name: ui-card
description: Card and grouped-surface rules for Exec desktop UI - the canonical bordered group, clickable tile cards, hero cards, and when NOT to use a card. Use whenever you wrap content in a bordered surface.
---

# Cards and Grouped Surfaces

## First decide: card or not

- A repeated list row is never a card. Rows go edge to edge inside one grouped surface (`ui-list-row`).
- A card is for a single self-contained thing: a group of rows, a start tile, a summary, a hero.
- Do not put a card inside a card. Nest with a quieter `rounded-compact-control border border-border bg-background/40` panel.

## 1. Grouped surface (the default)

The canonical string, shared by Settings, Loops, and Source Control:

```
overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline
```

Implemented four times today:
- `SettingsGroup` (adds `divide-rows`)
- `LoopCardGroup` and `LOOP_CARD` (`features/loops/components/LoopCardGroup.tsx`)
- `cardClass` (`source-control/components/SourceControlControls.tsx`)
- inline in `LoopsIndexTable`

For new work reuse the nearest one in your feature.
If a fourth feature needs it, promote it to a shared `components/` primitive instead of copying the string.

A labelled group puts the label above the card, not inside:

```tsx
<LoopCardGroup title="Runs" note="Last 30 days" action={<Button .../>}>
  ...rows
</LoopCardGroup>
```
Label: `mb-2 flex min-h-7 items-center justify-between px-1`, `type-hint normal-case tracking-normal text-muted-foreground`.

## 2. Clickable tile card (start cards, template cards)

```
interactive-card group flex min-h-[126px] flex-col rounded-card border p-3.5 text-left shadow-inset-hairline outline-none
transition-colors duration-(--duration-medium)
default: border-border bg-card/40        accent: border-primary/30 bg-primary/[0.07]
```
- A `button` (or link). Icon tile top-left (`size-7 rounded-sm bg-muted`), trailing chevron that nudges on hover.
- Title `type-caption font-semibold`, description `type-hint normal-case tracking-normal text-muted-foreground`.
- Grid: `grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3`.
- `accent` is for the one recommended option only.

## 3. Home project card

`bg-home-card`, hover `bg-home-card-hover`, `border-border`. Home only.

## 4. Hero card

Dashed empty state, see `ui-empty-state`.

## 5. Floating card

Menus, popovers, drawers: `ui-menu`, `ui-popover`, `ui-drawer`.

## Rules

- Radius `rounded-card` only. Inner tiles `rounded-sm` or `rounded-compact-control`.
- Shadow `shadow-inset-hairline` by default, `shadow-panel` only for raised heroes.
- Background `bg-card/60` for groups, `bg-card/40` for tiles. No raw colors.
- Hover is only on clickable cards, through `interactive-card`. A reading card has no hover.
- Whole-card click: make the card the button, or stretch a button with `after:absolute after:inset-0` and lift secondary controls with `relative z-10`.
- Cards in a grid share a min height so rows align.
- Never use a colored left border stripe. Status is a pill.
