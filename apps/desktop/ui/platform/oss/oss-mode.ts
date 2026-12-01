import { useState } from 'react';

let ossModeOverride: boolean | null = null;

/** Normalize a raw OSS mode string: only trimmed "1" or "true" (case-insensitive) enables OSS mode. */
export function parseOssModeFlag(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && /^(1|true)$/i.test(raw.trim());
}

/** Deterministic unit-test override for OSS mode; pass `null` to restore environment resolution. */
export function setOssModeForTests(value: boolean | null): void {
  ossModeOverride = value;
}

/**
 * True when Exec runs in self-hosted Open-Source Mode (`EXEC_OSS_MODE=1` / `true`).
 * Checks `import.meta.env.VITE_EXEC_OSS_MODE` first so Vitest suites can stub it per test,
 * then falls back to the build-time `__EXEC_OSS_MODE__` boolean defined by Vite.
 */
export function isOssMode(): boolean {
  if (ossModeOverride !== null) {
    return ossModeOverride;
  }
  const viteEnv = import.meta.env?.VITE_EXEC_OSS_MODE;
  if (typeof viteEnv === 'string' && viteEnv.trim().length > 0) {
    return parseOssModeFlag(viteEnv);
  }
  return typeof __EXEC_OSS_MODE__ !== 'undefined' && __EXEC_OSS_MODE__ === true;
}

/**
 * The mode as it was when the calling component first rendered. Hook order must be identical on every
 * render of one component instance, so a component that must pick between two hook implementations by
 * mode latches the answer here instead of re-reading `isOssMode()` on each render. In production the
 * mode never changes; this makes a test override that flips mid-life unable to reorder hooks either.
 */
export function useLatchedOssMode(): boolean {
  const [latched] = useState(isOssMode);
  return latched;
}
