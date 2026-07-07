/**
 * SecretsRedactionHook (PostToolUse) — impl guide §5.
 *
 * Scrubs secrets from tool results in place before they reach the event bus
 * (and thus the trace logger). Returns void; mutates `input.result`.
 */

import type { Hook, HookInput } from '../Hook.js';

const PATTERNS: Array<[RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{16,}/g, 'sk-«redacted»'], // OpenAI-style
  [/sk-ant-[A-Za-z0-9_-]{16,}/g, 'sk-ant-«redacted»'], // Anthropic
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, 'xox«redacted»'], // Slack
  [/ghp_[A-Za-z0-9]{20,}/g, 'ghp_«redacted»'], // GitHub
  [/AKIA[0-9A-Z]{16}/g, 'AKIA«redacted»'], // AWS access key id
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '«redacted-key»'],
];

function scrub(s: string): string {
  let out = s;
  for (const [re, repl] of PATTERNS) out = out.replace(re, repl);
  return out;
}

export const SecretsRedactionHook: Hook = {
  event: 'PostToolUse',
  priority: 50,
  async run(input: HookInput): Promise<void> {
    const r = input.result;
    if (!r) return;
    if (typeof r.summary === 'string') r.summary = scrub(r.summary);
    if (typeof r.raw === 'string') r.raw = scrub(r.raw);
    else if (r.raw && typeof r.raw === 'object') {
      try {
        r.raw = JSON.parse(scrub(JSON.stringify(r.raw)));
      } catch {
        /* leave non-serializable raw as-is */
      }
    }
  },
};
