---
name: ui-popover
description: Anchored popover panels in Exec desktop UI (non-menu content under a trigger, such as a calendar or schedule picker). Use when a small panel opens from a control.
---

# Popovers

## Reference

`apps/desktop/ui/components/AnchoredPopover.tsx` exports `AnchoredPopover` (re-exported by `features/loops/components/LoopAnchoredPopover.tsx`).

```tsx
<AnchoredPopover open={open} anchor={buttonRef} label="Schedule" width={320} onClose={close}>
  ...content
</AnchoredPopover>
```

- Portals to `ownerDocument.body`, fixed, `z-[80]`, `data-placement={placement}`.
- Supports `placement?: 'below' | 'above'` and `align?: 'start' | 'end'`, clamped to an 8px viewport margin.
- Surface: `rounded-card border border-border bg-card shadow-floating`.
- `role="dialog"` with `aria-label`.
- Closes on outside `pointerdown` (outside both panel and anchor), `Escape` (restoring focus to `anchor`), and window `resize`.
## When to use which overlay

| Need | Use |
|---|---|
| List of actions | `ui-menu` |
| Small panel with controls under a button | Popover (this skill) |
| Rich edit surface beside the page | `ui-drawer` |
| Blocking form | `ui-modal` |
| Blocking confirmation | `ui-confirm-dialog` |
| Hover hint | `ui-tooltip` |

## Rules

- Content is compact: `p-3`, controls at 28px.
- No nested scroll inside a popover unless the list is long (`max-h`, `quiet-scrollbar`).
- Focus moves into the panel only when it contains inputs.
- Restore focus to the anchor on Escape.
- Never open a popover on hover for something actionable.
