---
name: ui-confirm-dialog
description: Confirmation dialogs for destructive or irreversible actions in Exec desktop UI using Astryx AlertDialog and inline confirms. Use before delete, discard, reset, or stop.
---

# Confirmation

## Blocking confirm (AlertDialog)

```tsx
<AlertDialog
  isOpen={confirmDelete !== null}
  onOpenChange={(open) => { if (!open) clear(); }}
  title="Delete this Loop?"
  description="Existing Run records and reports will be kept."
  actionLabel="Delete Loop"
  cancelLabel="Keep"
  actionVariant="destructive"
  onAction={onDelete}
/>
```

Reference: `features/loops/components/LoopActionConfirmations.tsx`.

- Title is the question. Description states the consequence and what is preserved.
- `actionLabel` repeats the verb and noun. `cancelLabel` is `Cancel` or a specific safe word (`Keep`).
- `actionVariant="destructive"` only for destructive actions.
- The safe action is the default focus.

## Three-way (Studio)

Discard dialogs offer `Cancel` (ghost, `data-autofocus`), `Keep as draft` (secondary), and the destructive confirm (primary) in `CanvasDiscardDialog`.

## Inline confirm (dense panes)

Source control uses `ConfirmAction` / `ActionConfirmation` in the row itself, so a stage or discard does not open a dialog.
`ProgressModal` uses an inline cancel callout.
Use inline when the action is on one row and reversible-ish, and a dialog when it is irreversible or affects many things.

## Rules

- Prefer undo over confirm when the action can be reversed.
- Never confirm non-destructive actions.
- Never use `window.confirm`.
- Do not stack a confirm on top of another confirm.
