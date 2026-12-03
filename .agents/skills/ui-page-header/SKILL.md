---
name: ui-page-header
description: Page titles, section headings, eyebrows, back links, and toolbars in Exec desktop UI. Use when starting a page or a labelled section.
---

# Page Header and Headings

## Page header

`components/layout/PageSurface.tsx` exports `PageScreen` and `PageHeader`. Loops re-exports these alongside its back button and toolbar.

```tsx
<PageHeader eyebrow={<>Loops / Nightly</>} title="Nightly checks" badge={<StatePill .../>}
  subtitle="Runs every weekday at 9:00" actions={<Button .../>} />
```

- Eyebrow `text-[11.5px] text-muted-foreground`, `mb-1.5`.
- Title `truncate text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground`.
- Subtitle `mt-1 text-[13px] text-muted-foreground`.
- Actions right, `gap-2`, wrap below on narrow (`flex-col sm:flex-row`).
- Header bottom margin `mb-5`.

## Back link

`-ml-2 inline-flex w-fit items-center gap-1.5 rounded-sm px-2 py-1 text-[12.5px] font-medium text-muted-foreground interactive-surface hover:text-foreground` with `ChevronLeftGlyph`.
The `-ml-2` keeps the text optically aligned with the column.

## Settings header

`SettingsHeader`: optional 28px icon tile, `type-display` title, one-line description capped at 560px, actions right.

## Section heading

`text-[13.5px] font-medium tracking-[-0.01em] text-foreground`, in `mb-2.5 flex items-center justify-between gap-4` with optional trailing control (`SectionHeading`).
For a group label above a card use the quiet label instead (`ui-card`).

## Toolbar

`mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5`: search, filter pills, selects at `h-7`.

## Rules

- One `h1` per page, then `h2` for sections.
- Title truncates, never wraps the page.
- Titles are nouns or the user's own name for the thing.
- Do not use more than one title size inside one page.
