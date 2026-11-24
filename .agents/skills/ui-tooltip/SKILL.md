---
name: ui-tooltip
description: Tooltips in Exec desktop UI. Use when adding a hover hint to an icon-only control or to truncated text.
---

# Tooltips

Use Astryx `Tooltip`.

```tsx
<Tooltip content="Back" hasHoverIndication={false}>
  <button ...>...</button>
</Tooltip>
```

- Always pass `hasHoverIndication={false}`. Exec controls draw their own hover through `interactive-surface`.
- The child must be a single focusable element. Wrap non-focusable content in `<span className="inline-flex shrink-0">`.
- Content is short, sentence case, no period, no em dash.
- Tooltip repeats the accessible label for icon-only controls (`IconAction` does this).
- Do not add a tooltip that restates visible text.
- Do not put essential information, errors, or actions only in a tooltip.
- Do not tooltip disabled controls with the only explanation of why. Show the reason inline.

## Side effect to remember

Astryx renders each tooltip as a hidden `role="tooltip"` sibling.
In a list of rows that would break hairlines, so always use `divide-rows` (see `ui-list-row`) rather than `divide-y`.
