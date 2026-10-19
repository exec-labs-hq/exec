/** Plain-language copy for Exec's own background work: chat import and search updates. */
import type { BackgroundItem } from './processing.js';

export function backgroundMessage(item: BackgroundItem): string {
  if (item.state === 'failed' || item.state === 'blocked') {
    return item.kind === 'source'
      ? importFailureCopy(item.blocked_reason)
      : "Memory search couldn't be updated.";
  }
  if (item.state === 'queued') return 'Waiting to start automatically.';
  return item.kind === 'source'
    ? 'Collecting chats from your coding agent.'
    : 'Making your memories easier to find.';
}

export function backgroundTitle(item: BackgroundItem): string {
  return item.kind === 'source' ? `${item.title} chat import` : 'Updating memory search';
}

/** Only a failed search update can be retried by hand; imports retry themselves. */
export function canRetryBackground(item: BackgroundItem): boolean {
  return item.kind === 'index' && item.state === 'failed';
}

/** Recognize collection failures without showing file paths or raw diagnostics. */
function importFailureCopy(reason: string | null | undefined): string {
  const code = reason?.toLowerCase() ?? '';
  if (code.includes('unsupported schema') || code.includes('unsupported_schema')) {
    return "This agent's chat history format isn't supported yet.";
  }
  if (code.includes('permission denied') || code.includes('permission_denied') || code.includes('os error 13')) {
    return "Exec doesn't have permission to read the saved chats.";
  }
  if (code.includes('corrupt') || code.includes('json parse error')) {
    return "The saved chat history contains data we couldn't read.";
  }
  if (code.includes('exceeds maximum size')) return 'The saved chat history is too large to import safely.';
  if (code === 'root_missing') return "The agent's saved chats could not be found on this Mac.";
  return "We couldn't import this agent's saved chats.";
}
