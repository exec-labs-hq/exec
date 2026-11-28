import type { CompileTarget } from './compile.js';

export interface CompositionCspOptions {
  allowMotion3DRealm?: boolean;
}

const PLAYER_CSP_DIRECTIVES: readonly string[] = [
  "default-src 'none'",
  "script-src 'self' exec-studio: tauri: http://127.0.0.1:* http://localhost:*",
  "style-src 'unsafe-inline' 'self' blob: data: exec-studio:",
  "img-src 'self' blob: data: exec-studio: tauri:",
  "media-src 'self' blob: data: exec-studio:",
  "font-src 'self' data: exec-studio: tauri:",
  "worker-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

const CAPTURE_CSP_DIRECTIVES: readonly string[] = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'self' execmedia:",
  "style-src 'unsafe-inline' 'self' execmedia:",
  "img-src 'self' data: blob: execmedia:",
  "media-src 'self' blob: execmedia:",
  "font-src 'self' data: execmedia:",
  "worker-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

export function buildCompositionCsp(
  target: CompileTarget = 'player',
  options?: CompositionCspOptions,
): string {
  const directives = target === 'capture' ? CAPTURE_CSP_DIRECTIVES : PLAYER_CSP_DIRECTIVES;
  if (!options?.allowMotion3DRealm) {
    return directives.join('; ');
  }
  const scheme = target === 'capture' ? 'execmedia:' : 'exec-studio:';
  return directives
    .map((directive) => {
      if (directive === "connect-src 'none'") return `connect-src 'self' ${scheme}`;
      if (directive === "frame-src 'none'") return `frame-src 'self' ${scheme}`;
      if (directive === "child-src 'none'") return `child-src 'self' ${scheme}`;
      return directive;
    })
    .join('; ');
}

export function buildCompositionCspMetaTag(
  target: CompileTarget = 'player',
  options?: CompositionCspOptions,
): string {
  return `<meta http-equiv="Content-Security-Policy" content="${buildCompositionCsp(target, options)}">`;
}
