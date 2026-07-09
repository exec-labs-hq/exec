/**
 * devFlags.ts — compile-time local-dev feature flags, read once from Vite env.
 * Why: `make dev` runs an unsigned debug binary that can't reliably hold macOS
 * TCC grants, so the onboarding permission gate would trap you on step 2 with no
 * way forward. Setting `VITE_VOX_ENV=local` in apps/desktop/.env flips
 * PERMS_BYPASS so the wizard's Next button is enabled without the grants — for
 * UI iteration only.
 * How it fits: Wizard.tsx / PermissionLadder.tsx import PERMS_BYPASS. The flag is
 * double-gated on `import.meta.env.DEV`, so a production `vite build` (make
 * build) — where DEV is false and .env is absent — can never honor it, even if
 * the env value somehow leaks in.
 */

/** True only when developing locally (Vite dev server) with the opt-in flag. */
export const LOCAL_DEV = import.meta.env.DEV && import.meta.env.VITE_VOX_ENV === 'local';

/** Onboarding may advance past the permission ladder without real OS grants. */
export const PERMS_BYPASS = LOCAL_DEV;
