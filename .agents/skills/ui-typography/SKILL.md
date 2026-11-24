---
name: ui-typography
description: Type scale, weights, and text roles for Exec desktop UI. Use when setting font size, weight, mono text, labels, section headings, or hint text, or when writing text-[Npx] or text-[var(--...)].
---

# Typography

Exec type is small and quiet.
Sizes come from tokens in `styles/index.css`.

## Utilities

| Utility | Size | Use |
|---|---|---|
| `type-display` | 18px | Display face headings. |
| `type-message` | 14.5px | Title of an empty or unavailable surface. |
| `type-prompt` | 14.5px | Text a person composes. |
| `type-transcript` | 13px mono | Transcript content, mono settings input. |
| `type-caption` | 12.5px | Default body label, row title, menu item. |
| `type-hint` | 11.5px, uppercase, tracked | Fine print labels. |
| `type-micro` | 10px | Sentence-case metadata, count badges. |
| `type-mono` | 10.5px mono | Tool args, command output, diffs. |
| `type-button` | 12px, weight 500 | Button labels. |

## Sentence-case hint

`type-hint` is uppercase.
For a quiet sentence-case label use `type-hint normal-case tracking-normal text-muted-foreground`.
That combination is the standard row description, section note, and meta pill text.

## Pixel literals that are accepted

`text-[11.5px]`, `text-[12.5px]`, `text-[12px]`, `text-[13px]`, `text-[13.5px]`, `text-[10px]`, `text-[22px]` (page title).
Prefer the named utility when one exists.
Never invent a new size.

## Never

- `text-[var(--type-hint-size)]`. Tailwind reads a bare `var()` after `text-` as a color, so the size is lost.
- `text-xs`, `text-sm`, `text-base`, `text-lg` for new work (`text-xs` is tolerated only inside the existing source-control controls).
- Headings above 22px in app chrome.

## Roles

| Role | Classes |
|---|---|
| Page title | `text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground` |
| Section heading | `text-[13.5px] font-medium tracking-[-0.01em] text-foreground` |
| Row title | `type-caption font-semibold text-foreground` (or `font-medium` in settings) |
| Row description | `type-hint normal-case tracking-normal text-muted-foreground` |
| Group label | `type-hint normal-case tracking-normal text-muted-foreground` above the card |
| Field label (stacked) | `type-caption font-medium text-foreground` |
| Timestamps, counts | add `tabular-nums` |
| Paths, commands, ids | `font-mono` with `type-transcript` or `type-mono` |

## Weights

Only `font-medium` (500) and `font-semibold` (600).
No `font-bold` except the 8px file-type glyph.

## Truncation

- Single line: `min-w-0 truncate`. The parent flex child needs `min-w-0`.
- Multi line: `line-clamp-2`.
- Long unbroken text in notices: `break-words`.
