---
name: ui-toast
description: Transient notifications in Exec desktop UI - unified ExecToastCard toasts (showErrorToast and ErrorNotice) and the persistent notification inbox. Use when giving short-lived feedback or a persistent inbox item.
---

# Toasts and Notifications

For all error flows, follow [`.agents/skills/error-toast/SKILL.md`](../error-toast/SKILL.md).

## Which

| Need | Use |
|---|---|
| Imperative error or short transient info | `showErrorToast` / `showInfoToast` (`components/toast.tsx`) |
| Controlled error with retry, dismissal, or persistence | `<ErrorNotice>` (`components/ErrorNotice.tsx`) |
| Studio import limit or file notice | `CanvasImportToast` / `CanvasFileStatus` (delegates to `<ErrorNotice>`) |
| Something the user should find later | Notification inbox (`features/notifications`, standalone `notifications` route) |
| Success of an obvious action | Nothing. The UI state already shows it. |

## Unified Toast Surface (`ExecToastCard`)

- Rendered inside Astryx `LayerProvider` `ToastViewport` in `AppTheme.tsx` with `position="topEnd"`, `maxVisible={4}`, and `inset={{ top: 44, end: 12 }}`, clearing the 36px top chrome row by 8px so bottom-right form Save and Send controls are never occluded.
- `[data-toast-id]:has([data-exec-toast]) { max-width: 356px }` lives in `ui/styles/index.css`.
- Calm `--floating-panel` card (`border-strong`, `rounded-card`, `shadow-floating`, `356px` width) - never a solid red fill, horizontal divider, or secondary footer band.
- Compact single-row height when actionless; bottom-right action row (`mt-3`) when actions (`Try again`, `Open Settings`, `Restart Exec`, `Quit Exec`) are supplied.
- `ErrorNotice` computes `showDismiss = Boolean(onDismiss) || !unrecoverable`, giving every recoverable notice an explicit dismiss button while keeping unrecoverable notices persistent unless `onDismiss` is explicitly provided.
- Auto-hides after `6_000ms` (paused on hover, focus, and window blur); `persistent` unrecoverable notices disable auto-hide and swipe-dismissal.

## Inbox

- Entry is the `Inbox` row in `SidebarPrimaryActions` (showing the unread count badge), which navigates to the standalone workspace `notifications` route (`route === 'notifications'`, keeping the workspace sidebar mounted with `inboxActive === true`). `settings:notifications` embeds the same `NotificationsPage` (`embedded`) inside `SettingsOverlay`.
- `NotificationsPage` groups `NotificationList` sections by day (`Today`, `Yesterday`, `Earlier`) with filter pills (`All`, `Needs action`, and per-source pills) and `Mark all as read`.
- Rows follow `ui-list-row`: `NotificationRow`, whole row opens, dismiss sits above the stretched target, resolved rows mute text only.
- Source tag via `NotificationSourceToken`.
- Loading uses `NotificationListSkeleton`.

## Rules

- Max one toast per cause (pass a deterministic `uniqueID` to `showErrorToast`).
- Do not toast on every routine save.
- Toasts do not steal focus (`F6` enters the viewport; `Escape` dismisses focused dismissible toasts).
