const CSP_DIRECTIVES: readonly string[] = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'self' blob: data: file: exec-studio: tauri: http://127.0.0.1:* http://localhost:*",
  "style-src 'unsafe-inline' 'self' blob: data: file: exec-studio:",
  "img-src 'self' blob: data: file: exec-studio: http://127.0.0.1:* http://localhost:*",
  "media-src 'self' blob: data: file: exec-studio: http://127.0.0.1:* http://localhost:*",
  "font-src 'self' blob: data: file: exec-studio: tauri: http://127.0.0.1:* http://localhost:*",
  "worker-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

export function buildCompositionCsp(): string {
  return CSP_DIRECTIVES.join('; ');
}

export function buildCompositionCspMetaTag(): string {
  return `<meta http-equiv="Content-Security-Policy" content="${buildCompositionCsp()}">`;
}
