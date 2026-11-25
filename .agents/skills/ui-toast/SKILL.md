---
name: ui-toast
description: Transient notifications in Exec desktop UI - unified ExecToastCard toasts (showErrorToast and ErrorNotice) and the persistent notification bell and inbox. Use when giving short-lived feedback or a persistent inbox item.
---

# Toasts and Notifications

For all error flows, follow [`.agents/skills/error-toast/SKILL.md`](../error-toast/SKILL.md).

## Which

| Need | Use |
|---|---|
| Imperative error or short transient info | `showErrorToast` / `showInfoToast` (`components/toast.tsx`) |
| Controlled error with retry, dismissal, or persistence | `<ErrorNotice>` (`components/ErrorNotice.tsx`) |
| Studio import limit or file notice | `CanvasImportToast` / `CanvasFileStatus` (delegates to `<ErrorNotice>`) |
| Something the user should find later | Notification inbox (`features/notifications`) |
| Success of an obvious action | Nothing. The UI state already shows it. |

## Unified Toast Surface (`ExecToastCard`)

- Rendered inside Astryx `LayerProvider` `ToastViewport` (`position="bottomEnd"`, `maxVisible={4}`).
- Calm `--floating-panel` card (`border-strong`, `rounded-card`, `shadow-floating`, `356px` width) — never a solid red fill, horizontal divider, or secondary footer band.
- Compact single-row height when actionless; bottom-right action row (`mt-3`) when actions (`Try again`, `Open Settings`, `Restart Exec`, `Quit Exec`) are supplied.
- Auto-hides after `6_000ms` (paused on hover, focus, and window blur); `persistent` unrecoverable notices disable auto-hide and swipe-dismissal.

## Inbox

- `NotificationBell` in chrome, `NotificationInbox` and `NotificationList` as the list.
- Rows follow `ui-list-row`: `NotificationRow`, whole row opens, dismiss sits above the stretched target, resolved rows mute text only.
- Source tag via `NotificationSourceToken`.
- Loading uses `NotificationListSkeleton`.

## Rules

- Max one toast per cause (pass a deterministic `uniqueID` to `showErrorToast`).
- Do not toast on every routine save.
- Toasts do not steal focus (`F6` enters the viewport; `Escape` dismisses focused dismissible toasts).
