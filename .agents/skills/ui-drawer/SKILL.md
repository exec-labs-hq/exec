---
name: ui-drawer
description: Right-hand side drawers in Exec desktop UI using SideDrawer, for edit or configure flows that keep the page visible. Use when a form or detail slides over the current page.
---

# Drawers

File: `apps/desktop/ui/components/SideDrawer.tsx`.

```tsx
<SideDrawer label="Configure Loop" maxWidth={620} initialFocus="input" onClose={onCancel}>
  {(close) => (
    <>
      <button type="button" aria-label="Close Loop configuration"
        className="absolute right-3 top-3 z-10 flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
        onClick={close}><Icon icon={XGlyph} size="xsm" color="inherit" /></button>
      <Form onCancel={close} />
    </>
  )}
</SideDrawer>
```

## Behavior owned by SideDrawer

- Absolute, `inset-0 z-20`, fills the nearest positioned ancestor, so the parent must be `relative`.
- Scrim `bg-background/60`, click closes.
- Panel `h-full w-full border-l border-border bg-background shadow-floating`, width capped by `maxWidth` px.
- Enter and exit motion via `side-drawer-*` CSS with `data-state`, exit 260ms, 0 with reduced motion.
- Escape closes, Tab loops, initial focus goes to `initialFocus` (default `[data-autofocus="true"]`), focus returns to the opener unless `restoreFocus={false}`.
- `children` may be a function receiving the animated `close`. Always call `close`, not `onClose`, so the exit plays.

## You provide

- `label` (dialog name), `maxWidth` (about 480-620), content, a close button, and a heading inside.
- Primary and cancel actions at the bottom of the form, cancel calls `close`.

## Drawer vs modal

| Need | Use |
|---|---|
| Keep the page context visible, longer form or detail | Drawer |
| Short blocking form | `ui-modal` |
| Yes or no | `ui-confirm-dialog` |
| Persistent side content (files, changes) | Right panel (`ui-workspace-shell`), not a drawer |

## Rules

- Do not build another slide-over. Reuse `SideDrawer`.
- No nested drawers. Open a modal or confirm from inside instead.
- Content scrolls inside the panel, the scrim never scrolls.
- Keep the drawer mounted only while open, unmount on `onClose`.
