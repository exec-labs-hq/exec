import type { CompileTarget } from './compile.js';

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

export function buildCompositionCsp(target: CompileTarget = 'player'): string {
  const directives = target === 'capture' ? CAPTURE_CSP_DIRECTIVES : PLAYER_CSP_DIRECTIVES;
  return directives.join('; ');
}

export function buildCompositionCspMetaTag(target: CompileTarget = 'player'): string {
  return `<meta http-equiv="Content-Security-Policy" content="${buildCompositionCsp(target)}">`;
}
