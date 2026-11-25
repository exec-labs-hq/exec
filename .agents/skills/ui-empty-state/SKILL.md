---
name: ui-empty-state
description: Empty, unavailable, and not-yet-configured states in Exec desktop UI using EmptyStateCard hero, slot, and compact variants. Use whenever a surface has no content.
---

# Empty States

File: `apps/desktop/ui/components/EmptyStateCard.tsx`.

| Variant | Use | Shape |
|---|---|---|
| `hero` | Full surface empty (plans, memory, preview, bots) | Centered column, `rounded-card border border-dashed border-border bg-card/40 px-8 py-10 shadow-panel`, 48px icon tile, `text-base font-semibold` title, `max-w-sm` description, action row `mt-5`. |
| `slot` | Add-something row in a sidebar or drawer | Button, `rounded-sm border-dashed p-2`, 28px icon tile, truncated title and description. Requires `onClick`. |
| `compact` | Inline note in settings rows or narrow side panels (`<= 280px`) | Vertical stack (`flex-col gap-2.5 rounded-sm border-dashed p-3`): full-width horizontal `[32px icon + min-w-0 flex-1 title/description]` top row, with optional `action` stacked in a bottom row beneath it. |

```tsx
<EmptyStateCard icon={LoopGlyph} title="No Loops yet"
  description="A Loop repeats work on a schedule."
  action={<Button label="Create a Loop" variant="secondary" size="sm" onClick={create} />} />
```

- Dashed border signals "nothing here yet".
- Hover accents the icon tile to primary (`interactive-card`).
- Pass `onClick` to make the whole hero a button, with `ariaLabel`.

## Smaller cases

- Empty list inside a grouped surface: `<p className="px-4 py-10 text-center text-[12.5px] text-muted-foreground">No Loop matches these filters.</p>`
- Empty settings band: `SettingsEmpty` (title and description).
- Feature not available yet: a `SettingsRow` sentence, never a disabled control.

## Rules

- Title says what is missing. Description says what appears here or how to start.
- Offer at most one primary action.
- Do not show an empty state while loading. Show a skeleton (`ui-loading`).
- A filtered-empty result differs from first-use empty. Say so.
- No illustrations or emoji. One glyph in the icon tile.
- **Never place `action` inline beside `[icon + copy]` in `compact` cards or narrow rails (`<= 280px`).** A 3-column `[icon | flex-1 copy | shrink-0 button]` row starves the text column to `50-80px` and crushes short titles into 1-word vertical stacks (`No / matching / media`). Keep `[icon + copy]` horizontal across the full width and stack the action button in a bottom row beneath it.
