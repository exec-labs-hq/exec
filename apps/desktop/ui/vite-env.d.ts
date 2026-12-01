/**
 * Ambient Vite client types for the UI packages.
 * Why: gives TypeScript the shape of `import.meta.env` (DEV/PROD/etc.) so the
 * UI-only dev guards type-check. Without
 * this reference, `import.meta.env.DEV` is a compile error.
 * How it fits: picked up by tsconfig `include: ["ui"]`; declarations only, no
 * runtime output.
 */
/// <reference types="vite/client" />

declare const __EXEC_OSS_MODE__: boolean;

interface ImportMetaEnv {
  readonly VITE_EXEC_OSS_MODE?: string;
}
