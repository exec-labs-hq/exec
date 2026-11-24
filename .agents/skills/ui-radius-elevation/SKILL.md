---
name: ui-radius-elevation
description: Corner radius, border, and shadow rules for Exec desktop UI. Use when rounding a surface, choosing a border, adding depth, or reaching for rounded-lg, rounded-md, shadow-lg, or a custom shadow.
---

# Radius, Borders, Elevation

## Radius

Only these classes exist in Exec UI.

| Class | Value | Use |
|---|---|---|
| `rounded-card` | 12px | Surfaces: cards, grouped lists, modals, menus, popovers, banners, notices. |
| `rounded-sm` | 9px | Element controls: buttons, rows, inputs, icon buttons, small tiles, alerts. |
| `rounded-compact-control` | 5px | Dense micro controls: meta pills, 24px buttons, checkbox, skeleton bars, tiny tiles, nested panels. |
| `rounded-pill` | 28px | Pills, count badges, status dots, progress. |
| `rounded-full` | 9999px | Circles, avatars. |
| `rounded-t-card`, `rounded-t-dock` | | Docked sheets only. |

Nested rule: an inner element is one step smaller than its container (card 12, row control 9, micro 5).

Forbidden: `rounded`, `rounded-xs`, `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-[Npx]`.
A CSS rule uses `var(--radius-card)`, `var(--radius-sm)`, `var(--radius-compact-control-base)`.

## Borders

- 1px only. `border border-border` is default.
- Rows inside a group are separated by `divide-rows`, never per-row borders (`ui-list-row`).
- A dashed border (`border-dashed border-border`) means empty or placeholder (`ui-empty-state`).
- Never use a thick border for emphasis. Use `border-border-strong` or `border-primary`.

## Shadows

| Class | Use |
|---|---|
| `shadow-inset-hairline` | Top highlight on cards and group surfaces. The default for cards. |
| `shadow-panel` | Secondary raised surfaces, hero empty states, browser frame. |
| `shadow-control` | Controls with real elevation. Rare. |
| `shadow-floating` | Menus, popovers, drawers, modals, floating cards. |

Light theme sets these to `none`, so never rely on a shadow for meaning.
Forbidden: `shadow-sm`, `shadow-md`, `shadow-lg`, `shadow-xl`, `shadow-2xl`, `shadow-[...]` with rgba.

## Elevation ladder

1. Page: `bg-background`, no border.
2. Group or card: `bg-card/60 border border-border shadow-inset-hairline rounded-card`.
3. Raised hero: add `shadow-panel`.
4. Floating: `bg-floating-panel border-border-strong shadow-floating rounded-card`.

## Audit

```sh
grep -rnE 'rounded-(xs|md|lg|xl|2xl|\[)|shadow-(sm|md|lg|xl|2xl)\b' apps/desktop/ui --include=*.tsx | grep -v __tests__
```
