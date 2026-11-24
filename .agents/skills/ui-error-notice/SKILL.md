---
name: ui-error-notice
description: How errors are shown in Exec desktop UI - ErrorNotice for recoverable failures, field status for validation, Banner for section state, and what never to show. Use whenever something can fail.
---

# Showing Errors

## Choose

| Situation | Use |
|---|---|
| A failed action the user can retry or dismiss | `ErrorNotice` (`components/ErrorNotice.tsx`) |
| Invalid form field | Field `status={{ type: 'error', message }}` (`ui-text-input`) |
| Persistent section or page state (stale data, paused) | `ui-banner` |
| Settings failure | `SettingsError` (wraps `ErrorNotice`) |
| Whole surface unavailable | `ui-empty-state` with a recovery action |
| Lazy chunk failed | `LazySurfaceBoundary` recovery (`components/LazySurface.tsx`) |

## ErrorNotice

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

- Controlled and opaque. The caller owns retry state and dismissal.
- Surface: `rounded-card border bg-card px-3.5 py-2.5 shadow-inset-hairline`, `role="alert"`.
- Border by status: `border-destructive/20`, `border-warning/25`, `border-border-strong`.
- Leading status dot `size-2 rounded-pill ring-4` with `bg-destructive`, `bg-warning`, or `bg-primary`.
- Title `text-[13px] font-medium`, description `text-[12.5px] text-muted-foreground`.
- Actions are 24px buttons (`rounded-sm border-border-strong bg-muted`). One in-flight action at a time, spinner while pending.
- If an action throws, the notice shows `failureMessage` or `That didn't work. Try again.` in destructive text.
- Dismiss returns focus to the element that had it before.
- Floating stack: container `fixed left-1/2 top-12 z-[90] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col gap-2`, each notice adds `shadow-floating` (`ProjectFlowOverlays`).

## Copy

Pattern: what happened, what is safe, what to do (`ui-copy-voice`).
Never show raw errors, codes, paths of internal services, or banned jargon.
Map errors to friendly text in the feature model, not in the component.

## Rules

- Always announced (`role="alert"`), never only colored.
- Keep the user's input and context. Do not clear a form on failure.
- Offer a retry when retry can work. If it cannot, say what else to do.
- One notice per failure. Do not stack duplicates.
- Do not use a toast for an error that needs a decision.
