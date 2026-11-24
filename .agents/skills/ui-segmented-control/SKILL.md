---
name: ui-segmented-control
description: Segmented controls, mode toggles, and filter pills in Exec desktop UI. Use for a 2-3 option switch, a view mode, or filter chips.
---

# Segmented Controls

## Components

| Component | File | Use |
|---|---|---|
| `SettingsSegmented` | `features/settings/primitives/components/SettingsSegmented.tsx` | 2-3 exclusive choices in Settings. |
| `ModeToggle` | `components/ModeToggle.tsx` | Icon (optionally labeled) mode switch with one gliding thumb. |
| `Pill` | `features/loops/components/LoopSurfaceControls.tsx` | Filter chips, `role="tab"` or `radio`. |
| Scope switch | `AgentSessionsToolbar.tsx` | Compact tablist scope toggle. |

## Anatomy (SettingsSegmented)

```
container: role="radiogroup" aria-label  flex h-7 gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5
item:      role="radio" aria-checked      h-6 rounded-compact-control px-2 type-button
active:    border border-border-strong bg-card font-medium text-foreground
inactive:  border border-transparent text-muted-foreground interactive-surface hover:text-foreground
```

## Filter pill

`h-7 rounded-sm px-2.5 text-[11.5px]`.
Selected `bg-accent text-foreground`.
Unselected `text-muted-foreground interactive-surface hover:text-foreground`.

## ModeToggle

Generic `ModeToggle<Value>` with `ariaLabel`, `value`, `items: {value,label,glyph}`, `onChange`, `showLabels`.
Thumb motion uses `duration-(--duration-segment)`.
Radius is `rounded-pill` for icon only, `rounded-compact-control` with labels.

## Rules

- Max three options. More becomes a select (`ui-select`) or tabs (`ui-tabs`).
- Selection changes content in place, never navigates away.
- Exactly one is always selected.
- Active uses a fill or border, never only a color change.
- Do not use a segmented control for views with their own page content. That is tabs.
