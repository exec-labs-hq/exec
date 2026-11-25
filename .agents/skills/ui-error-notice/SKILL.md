---
name: ui-error-notice
description: How errors are shown in Exec desktop UI - Toast-only errors via ErrorNotice and showErrorToast, neutral empty states when data is absent, and what never to show. Use whenever something can fail.
---

# Showing Errors

Canonical full guide: [`.agents/skills/error-toast/SKILL.md`](../error-toast/SKILL.md).

## Choose

| Situation | Use |
|---|---|
| Stateful recoverable failure or retryable action | `<ErrorNotice>` (`components/ErrorNotice.tsx`, projects to `ToastViewport`) |
| Imperative event / shortcut / clipboard / async failure | `showErrorToast(message, uniqueIDOrOptions)` (`components/toast.tsx`) |
| Settings failure | `<SettingsError>` (wraps `<ErrorNotice>`, projects to `ToastViewport`) |
| Whole surface has no data after a load failure | Pair `<ErrorNotice>` with a calm neutral `ui-empty-state` / `text-muted-foreground` placeholder |
| Lazy chunk failed | `LazySurfaceBoundary` (`components/LazySurface.tsx`, neutral region + `showErrorToast`) |

## ErrorNotice (Toast Projection)

```tsx
<ErrorNotice
  title="Couldn't complete that action"
  description={message}
  status="error"            // 'error' | 'warning' | 'info'
  action={{ label: 'Try again', onClick: retry, failureMessage: "That didn't work. Try again." }}
  secondaryAction={...}
  onDismiss={dismiss}
/>
```

- Renders `null` inline (`host.innerHTML === ''`) and projects into the window's `ToastViewport` (`bottomEnd`) via `ExecToastCard`.
- Never wrap `<ErrorNotice>` or `<SettingsError>` in spacing `<div>`s or custom `fixed` stacks.
- Surface: unified `--floating-panel` (`border-strong`, `rounded-card`, `shadow-floating`), soft `20px` status badge, `13px` title, `12px` muted description, top-right `X` dismiss button, and seamless **bottom-right** action buttons (no divider or footer band).
- One in-flight action at a time (`aria-busy`, spinner); caught action throws replace `actionError` without exposing raw exceptions.

## Rules

- All user-facing errors are Toast-only. Never build inline `<Banner status="error">` or `<p role="alert">` error text.
- Never call both `showErrorToast` and mount `<ErrorNotice>` for the same failure.
- Never show raw errors, codes, paths of internal services, em-dashes, or banned jargon (`ui-copy-voice`).
