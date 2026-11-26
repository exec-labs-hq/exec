---
name: ui-spacing-density
description: Control heights, paddings, gaps, and widths for Exec desktop UI so new screens match the compact density. Use when sizing any control, row, card padding, gap, or content column.
---

# Spacing and Density

Compact by default.
Spacing steps are on Tailwind's 4px scale, half steps allowed (`gap-1.5`, `py-2.5`).

## Control heights

| Control | Height |
|---|---|
| Settings button, input, segmented | `h-7` (28px) |
| Source-control `Action`, `CompactSelect` | `h-6` (24px) |
| Icon action | `size-7` / `h-7 w-7` |
| Small icon button (notice, dismiss) | `size-6` |
| Menu item | `h-8`, compact `h-7` |
| Tool call row | `h-7` |
| Section header row | `h-8` |
| Meta pill | `h-5` |
| Count badge | `h-4 min-w-4` |
| Astryx `Button` | `size="sm"` by default in dialogs and toolbars |

## Row padding

- Settings row: `px-3.5 py-3`.
- Loop and list row: `px-4 py-3`.
- Notification row: `px-4 py-3`, dense `py-2.5`.
- Disclosure header: `px-2.5`, body `px-2.5 py-2`.
- Card body: `p-4`. Compact card: `p-3`. Slot row: `p-2`.
- Hero empty state: `px-8 py-10`.

## Gaps

- Icon to label: `gap-1.5`.
- Row internals: `gap-3`.
- Chip group: `gap-1.5`.
- Between stacked blocks on a page: `space-y-5` or `mb-5`.
- Label above a card group: `mb-2`.

## Widths

- Page column: `mx-auto w-full max-w-[920px] px-8` (narrow `max-w-[880px]`).
- Settings column: centered `mx-auto w-full max-w-[880px] px-8 pb-10` inside `SettingsOverlay` (`data-settings-fill` opts out to full-bleed width and height for views like Archive).
- Row description cap: `max-w-[560px]`.
- Rail: sidebar default 280 (`52px` collapsed), right panel default 300, min 220, max 420 (`components/layout/rail-width.ts`, dynamic per-rail CSS width budgets). Top chrome row and panel headers are 36px (`h-9`), sidebar footer row is about 40px, and columns run flush to the bottom window edge.
- Menu: fixed `width` prop, 8px viewport margin.
- Drawer: `maxWidth` prop in px, full width when narrower.
- Modal: `width` 640 default.

## Rules

- Do not add vertical padding to make a control "feel" bigger. Use the height tokens above.
- Hit targets under 24px are not allowed for pointer controls.
- Use `shrink-0` on icons, pills, and time stamps so text truncates instead.
- Nothing may change layout on hover. Wash and border only.
