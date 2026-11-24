---
name: ui-toast
description: Transient notifications in Exec desktop UI - floating notice stacks, the Studio import toast, the notification bell and inbox. Use when giving short-lived feedback or a persistent inbox item.
---

# Toasts and Notifications

## Which

| Need | Use |
|---|---|
| Failure of an action, needs a decision | `ErrorNotice` in the floating stack (`ui-error-notice`) |
| Short feedback inside Studio (import limits) | `CanvasImportToast` pattern |
| Something the user should find later | Notification inbox (`features/notifications`) |
| Success of an obvious action | Nothing. The UI state already shows it. |

## Floating stack

Top center, `fixed left-1/2 top-12 z-[90] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col gap-2 overflow-y-auto`.
Items are `ErrorNotice` with `className="shadow-floating"`.

## Auto-dismiss pattern (Studio toast)

- `role="alert"` with `aria-live`.
- Dismiss after 8s (`AUTO_DISMISS_MS = 8_000`).
- Pause the timer while hovered or focused.
- Reset hover and focus state when the toast id changes.
- Always include a dismiss button.

## Inbox

- `NotificationBell` in chrome, `NotificationInbox` and `NotificationList` as the list.
- Rows follow `ui-list-row`: `NotificationRow`, whole row opens, dismiss sits above the stretched target, resolved rows mute text only.
- Source tag via `NotificationSourceToken`.
- Loading uses `NotificationListSkeleton`.

## Rules

- Errors never auto-dismiss without the user having time to read. Prefer no auto-dismiss for errors.
- Max one toast per cause.
- Do not toast on every save.
- Toasts do not steal focus.
