---
name: ui-modal
description: Form and info dialogs in Exec desktop UI using the shared Modal, its density and bare modes, the exec-modal height fix, and ProgressModal for in-flight operations. Use for any blocking dialog that is not a plain confirmation.
---

# Modals

File: `apps/desktop/ui/components/Modal.tsx` (wraps Astryx `Dialog`, `Layout`, `DialogHeader`).

```tsx
<Modal open={open} title="Clone repository" subtitle="From a GitHub URL"
  onClose={close} onSubmit={submit} busy={busy}
  footer={<>
    <Button label="Cancel" variant="secondary" size="sm" onClick={close} isDisabled={busy} />
    <Button type="submit" label="Clone" variant="primary" size="sm" isLoading={busy} />
  </>}>
  <VStack gap={3}>...fields</VStack>
</Modal>
```

## Props

| Prop | Meaning |
|---|---|
| `title`, `subtitle` | Header. Title names the dialog. |
| `onSubmit` | Form submit. Command+Enter also submits. Ignored while `busy`. |
| `width` | Default 640. |
| `maxHeight` | Default `min(760px, calc(100vh - 48px))`. |
| `density` | `default` or `compact` (adds `exec-modal--compact`, for single-object actions). |
| `purpose` | `info`, `form`, `required` (required cannot be dismissed casually). |
| `busy` | Blocks submit and outside-click close, sets `aria-busy`. |
| `bare` | Children render edge to edge with no header, form, or footer, for surfaces that draw their own frame. `title` still labels it. |

## Required details

- Footer: secondary left of primary, Cancel first. Primary is the only `variant="primary"`.
- Mark the first field `hasAutoFocus`, or add `data-autofocus="true"`.
- The `.exec-modal` class (set by `Modal`) applies the height fix in `styles/console.css`. Never wrap Astryx `Dialog` yourself without it.
- Outside click closes except when `busy`.

## During an operation

Never keep the form modal visible while work runs.
Use `ProgressModal` (`features/projects/components/ProgressModal.tsx`).
It bypasses the Astryx Layout chain so height follows content, shows phase, percent or indeterminate bar, elapsed time, cancel with inline confirm, and a bounded stage transcript.
Progress bar tokens: fill `bg-primary`, track `bg-muted`, `h-[3px]`, `duration-(--duration-medium)`, indeterminate `w-1/3 animate-pulse`.

## Rules

- Keep copy short (`ui-copy-voice`).
- Max one modal open. Confirmations from within a modal use `ui-confirm-dialog`.
- Errors show inside the modal as field `status` or an `ErrorNotice`, not as a toast.
- Do not build long multi-step flows in a modal. Use a page or drawer.
