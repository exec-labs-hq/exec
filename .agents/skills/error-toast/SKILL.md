---
name: error-toast
description: Implement Toast-only error handling, recovery actions, copy sanitization, and Voice Pill error cues across Exec. Use whenever adding, modifying, or reviewing error flows, async actions, IPC calls, forms, modals, or voice interactions.
---

# Skill: Exec Toast-Only Error Handling

Use this skill whenever adding, modifying, or reviewing error handling, async mutations, IPC calls, form validation, recovery states, or Voice Pill failure flows across Exec.

Canonical UX & copy rules: [`docs/architecture/error-ux.md`](../../../docs/architecture/error-ux.md).

---

## 1. Non-Negotiable Core Mandate: Toast-Only Errors

Every user-facing error across Exec Console, Auth, and standalone windows MUST be surfaced **exclusively** as an Exec Toast (`showErrorToast` or `<ErrorNotice>` / `<SettingsError>`).

- **NEVER** render inline `<Banner status="error">`, inline `<p role="alert">`, `<div role="alert">`, `<span role="alert">`, red `text-destructive` / `text-danger` error text, or custom floating alert divs inside layouts, modals, drawers, toolbars, or sidebars.
- **NEVER** wrap `<ErrorNotice>` or `<SettingsError>` in spacing `<div>`s (`<div className="mb-2">`, `<div className="px-3.5 py-2.5">`): both return `null` inline and project into the window's `ToastViewport`, so wrapper `<div>`s leave phantom empty gaps.
- **NEVER** leave a screen or panel completely blank when an initial load fails (`if (error) return <ErrorNotice ... />` alone): render `<ErrorNotice ... />` alongside a calm, neutral `text-muted-foreground` empty placeholder so the pane stays coherent after the toast auto-hides.

---

## 2. Canonical Toast Visual Anatomy (`ExecToastCard.tsx` + `index.css`)

Do not restyle individual toasts or invent custom toast markup. All toasts render through [`apps/desktop/ui/components/ExecToastCard.tsx`](../../../apps/desktop/ui/components/ExecToastCard.tsx) inside Astryx `Toast` (`.astryx-toast:has([data-exec-toast])` in [`apps/desktop/ui/styles/index.css`](../../../apps/desktop/ui/styles/index.css)):

- **Unified Surface**: Calm dark `--floating-panel` card (`1px solid var(--border-strong)`, `rounded-card`, `shadow-floating`, `356px` width). Never use a solid red inverted background, a horizontal divider line (`border-t`), or a different-colored footer band.
- **Header Row**:
  - Left `20x20px` (`size-5`) soft status badge (`rounded-sm bg-destructive/15 text-destructive` with `AlertCircle`).
  - `13px font-medium text-foreground` title and optional `12px text-muted-foreground` description.
  - Compact top-right `X` dismiss button (`showDismiss`, omitted only on unrecoverable `persistent` recovery toasts without `onDismiss`).
- **Action Placement**:
  - **No actions**: Compact single-row toast (~40px height).
  - **With actions** (`Try again`, `Open Settings`, `Restart Exec`, `Quit Exec`): Actions ALWAYS sit in a seamless **bottom-right row** (`mt-3 flex items-center justify-end gap-1.5`) on the same `--floating-panel` surface — never crammed horizontally beside the text.

---

## 3. Choosing the Right Primitive

### Pattern A: Imperative Errors (`showErrorToast`)
Use [`showErrorToast`](../../../apps/desktop/ui/components/toast.tsx) inside event handlers, clipboard/reveal/external-URL callbacks, keyboard shortcuts, context menus, and fire-and-forget async mutations:

```ts
import { showErrorToast } from '../../../components/toast.js';

try {
  await navigator.clipboard.writeText(value);
} catch {
  showErrorToast("Couldn't copy to clipboard. Try again.", 'clipboard:copy');
}
```

With optional description or bottom-row retry action:
```ts
showErrorToast("Couldn't move tab to a separate window.", {
  description: 'Try detaching the tab again.',
  uniqueID: `tab:detach:${tabId}`,
  action: {
    label: 'Try again',
    onClick: () => retryDetach(tabId),
    failureMessage: "Still couldn't move that tab. Try again.",
  },
});
```
Always pass a deterministic `uniqueID` scoped to the operation so rapid repeated triggers overwrite in place instead of stacking duplicates.

### Pattern B: Controlled Stateful Errors (`<ErrorNotice>` / `<SettingsError>`)
Use [`<ErrorNotice>`](../../../apps/desktop/ui/components/ErrorNotice.tsx) (or `<SettingsError>` in `features/settings/`) when React state owns `error: string | null`, controlled dismissal, flight-fenced retries, or `persistent` lifecycle gates:

```tsx
{error && (
  <ErrorNotice
    title="Couldn't load sessions"
    description={error}
    action={{ label: 'Try again', onClick: retry }}
    onDismiss={() => setError(null)}
  />
)}
```

- `<ErrorNotice>` fences concurrent clicks (`aria-busy`, spinner, disabled sibling actions), catches rejected `action.onClick()` promises without leaking raw exception messages, restores outside focus on manual dismiss, and prevents `persistent` toasts (`ExecRecovery`, `ClerkStorageNotice`, disk-conflict gates) from being swiped away.

### Anti-Pattern: Double Toasting
**Never** call `showErrorToast(...)` AND set state that mounts `<ErrorNotice>` / `<SettingsError>` for the same failure — that dispatches two separate `uniqueID`s and stacks duplicate toasts. Pick **one** owner per failure path.

---

## 4. Copy, Sanitization & Jargon Rules

1. **Never Leak Raw Backend/Exception Strings**:
   - `ui/platform/tauri/operations.ts:errorMessage(_reason, fallback)` intentionally ignores `_reason`. Always supply clear, task-specific user copy (e.g. `"Couldn't clone repository. Check the URL and your network, then try again."`).
   - Never coerce unknown errors with `String(reason)` (`[object Object]`). `safeToastText` strips control characters, replaces em-dashes, and bounds length (`<= 220` chars).
2. **Forbidden Jargon & Punctuation**:
   - Forbidden in user-facing strings: `sidecar`, `local service`, `handshake`, `transport`, `rejected`, `bridge`, `WriteAcceptance`, `SIGKILL`, `SIGTERM`, `IPC`, `native process`, `host unresponsive`.
   - Never use the em-dash character (`—`) in UI copy; use a plain dash (`-`).
3. **Standard Action Labels**:
   - Retry scoped action: `Try again` (never `"Retry"`, `"Refresh"`, or `"Reload"`).
   - App lifecycle: `Restart Exec`, `Quit Exec` (via `restartExec()` / `quitExec()` from `ui/platform/tauri/app.ts`).

---

## 5. Voice Pill & Separate Error Audio Cue

Voice failures have two coordinated channels:
1. **Immediate Audio Cue (`VoiceCue::Error`)**: Native shell plays `apps/desktop/src-tauri/sounds/voice-error.wav` (`voice_cues.rs`, `voice_input/talk_cues.rs`, `voice_keys.rs`) whenever a call enters `SessionState::Error` or hotkey/admission/permission checks fail (suppressing simultaneous `VoiceCue::Stop` collision).
2. **Visual Surface**:
   - **Exec Console focused**: Surface errors exclusively via Toast (`VoiceErrorGate` -> `<ErrorNotice>` or `showErrorToast`). Never render red error text inside `VoiceHuddleDock` or inline above the composer.
   - **Exec Console in background**: `CompanionApp` (`<ThemeProvider withLayers={false}>`) keeps the floating `VoiceCallPill` visible with concise recovery copy (`Try again` / `Permissions` + `Dismiss`).

---

## 6. Unit Testing & Targeted Verification

1. **Asserting Toasts in Vitest (`jsdom`)**:
   - `<ErrorNotice>` renders `null` in the caller container (`expect(host.innerHTML).toBe('')`) and projects into `document.body` (`[data-exec-toast]`, `[role="alert"]`) when outside `<ThemeProvider>`, or into `ToastViewport` inside `<ThemeProvider>`.
   - For imperative `showErrorToast` calls in hook/unit tests without mounting `<ThemeProvider>`, subscribe via `onToastDispatchedForTest` from `ui/components/toast.tsx`:
     ```ts
     const toasts: string[] = [];
     const off = onToastDispatchedForTest((e) => toasts.push(e.body));
     // ... trigger failure ...
     expect(toasts).toContain("Couldn't copy to clipboard. Try again.");
     off();
     ```
2. **Targeted Verification Only While Coding**:
   - Run only the specific test files you edited or created:
     ```bash
     (cd apps/desktop && npx vitest run ui/path/to/__tests__/MyFeature.test.tsx)
     node scripts/agents/check-line-counts.mjs
     ```
   - Keep every new or modified file strictly `< 300` lines.
