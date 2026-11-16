const FALLBACK = 'This coding task could not finish.';
const INTERNAL_DIAGNOSTIC = /\b(?:sidecar|local service|handshake|transport|rejected|bridge|WriteAcceptance|SIGKILL|SIGTERM|IPC|native process|host unresponsive|spawn|syscall|errno|EACCES|ENOENT|EPERM|ENOTDIR|EISDIR|EMFILE|ENFILE|ENOSPC|EIO|EBADF)\b|\b(?:I\/?O error|os error\s+\d+)\b|\b(?:failed|unable|could not|cannot|couldn't) to (?:read|write|open|launch|spawn|execute)\b/i;

/** Keep useful account/model guidance while removing local diagnostics and sensitive values. */
export function safeHarnessErrorCopy(message: string): string {
  if (!message.trim() || INTERNAL_DIAGNOSTIC.test(message)) return FALLBACK;
  return message.trim()
    .replace(/\u2014/g, '-')
    .replace(/\s*\[request[_-]?id=[^\]]+\]\s*/gi, ' ')
    .replace(/\s+\./g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/-]+=*/gi,
      (value, label: string) => `${label}[redacted]${value.match(/[.]+$/)?.[0] ?? ''}`)
    .replace(/(\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|secret|password|authorization)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi,
      (value, label: string) => `${label}[redacted]${value.match(/[.!?]+$/)?.[0] ?? ''}`)
    .replace(/\b(?:sk-|sk_|gh[pousr]_|github_pat_|xox[baprs]-|AIza)[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/(["'])(?:file:\/\/)?(?:\/|~\/|[A-Za-z]:[\\/])[^"'\r\n]+\1/g, '[path]')
    .replace(/(?:file:\/\/[^\s"'<>]+|\b[A-Za-z]:[\\/][^\s"'<>]+|~\/[^\s"'<>]+|(?<![:/\w])\/[^\s"'<>]+)/g,
      path => `[path]${path.match(/[.,;:!?]+$/)?.[0] ?? ''}`);
}
