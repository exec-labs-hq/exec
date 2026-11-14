/** Pure display-boundary filtering; never return local IO details or credentials. */
export function isLocalDiagnosticError(text: string): boolean {
  return /\b(?:EACCES|ENOENT|EPERM|ENOTDIR|EISDIR|EMFILE|ENFILE|ENOSPC|EIO|EBADF)\b|\b(?:I\/?O error|os error\s+\d+)\b/i.test(text)
    || /^(?:Error:\s*)?spawn(?:Sync)?\b/i.test(text.trim())
    || /\b(?:failed|unable|could not|cannot|couldn't) to (?:read|write|open|launch|spawn|execute)\s+(?:(?:file|directory)\s+)?["']?(?:\/|~\/|[A-Za-z]:[\\/])/i.test(text);
}

export function redactVendorSensitiveText(text: string): string {
  return text
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/-]+=*/gi,
      (value, prefix: string) => `${prefix}[redacted]${value.match(/[.]+$/)?.[0] ?? ''}`)
    .replace(/(\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|secret|password|authorization)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi,
      (value, prefix: string) => `${prefix}[redacted]${value.match(/[.!?]+$/)?.[0] ?? ''}`)
    .replace(/\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AIza)[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/(["'])(?:file:\/\/)?(?:\/|~\/|[A-Za-z]:[\\/])[^"'\r\n]+\1/g, '[path]')
    .replace(/(?:file:\/\/[^\s"'<>]+|\b[A-Za-z]:[\\/][^\s"'<>]+|~\/[^\s"'<>]+|(?<![:/\w])\/[^\s"'<>]+)/g,
      path => `[path]${path.match(/[.,;:!?]+$/)?.[0] ?? ''}`);
}
