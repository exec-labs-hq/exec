---
name: ui-clerk-auth
description: Clerk account and sign-in surfaces in Exec desktop - appearance contract, the auth window, and signed-in gate. Use when opening Clerk UI or changing sign-in visuals.
---

# Clerk and Auth Surfaces

Clerk renders the account UI. Exec only styles it through `execClerkAppearance()` in `apps/desktop/ui/platform/clerk/clerk-appearance.ts`.

## Rules

- Pass `execClerkAppearance()` to every `openUserProfile` call.
- Set documented `variables` only. Never set `appearance.elements`, because descriptors are shared and one override restyles another surface.
- Colors are read from `index.css` custom properties at open time (`COLOR_MAP` maps Clerk variable to Exec token). Do not restate a value in TypeScript.
- Exec owns the trigger (sidebar account row). Do not use Clerk's `UserButton`.
- Account and identity fields read from Clerk (`useUser`, `useClerk`). Never copy them into local state.
- Never expose backend secrets in `VITE_*`.

## Auth window

- `ui/auth/` is the standalone sign-in window (`auth.html`, `AuthProviderState.tsx`).
- `AuthHero.tsx` is the only surface allowed raw `#0a0a0a` and `#fff` (light card on dark).
- `ConsoleAuthRoot.tsx` gates the Console on a signed-in Clerk user. Exec has no organization selection or organization gate.

## Copy

Auth errors follow `ui-copy-voice` and `ui-error-notice`. Never show provider error codes.
