---
name: ui-disclosure
description: Collapsible sections and disclosure headers in Exec desktop UI (PanelDisclosure, FileSection, tool-call rows). Use when content can be folded.
---

# Disclosure

## PanelDisclosure

`features/workspace/source-control/components/PanelDisclosure.tsx`

```tsx
<PanelDisclosure title="Staged" icon={CheckGlyph} description="3" defaultOpen>
  ...
</PanelDisclosure>
```

- Container is the grouped surface (`cardClass`) or `nested` (`rounded-compact-control border border-border bg-background/40`).
- Header: button `h-8 px-2.5 text-xs font-medium text-muted-foreground`, `interactive-surface`, chevron (`ChevronDownGlyph` open, `ChevronRightGlyph` closed) in a `size-3.5` box, optional icon, truncating title, optional count badge.
- Body: `border-t border-border px-2.5 py-2`.
- Uses `aria-expanded`, `aria-controls`, and `hidden={!isOpen}`. The body stays mounted so editors keep state.
- Controlled via `open` and `onToggle`, or uncontrolled via `defaultOpen`.

## Tool-call row (transcript)

Single line, `h-7`, collapsed by default (failures included), reveals payloads on demand.
Reading surfaces: no hover wash on the header (`ui-motion-interaction`).
See `ui-transcript-thread`.

## Rules

- One chevron, left, rotating by swapping glyph. Do not animate height with layout shifts.
- Header is a real button. Whole header is the target.
- Default closed for secondary detail, open for primary content.
- Do not nest more than one level.
- Counts go in the right-aligned badge (`rounded-pill bg-muted type-micro`).
