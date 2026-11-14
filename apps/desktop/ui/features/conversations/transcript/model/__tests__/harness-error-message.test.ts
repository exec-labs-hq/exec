import { expect, test } from 'vitest';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { harnessErrorMessage } from '../harness-transcript/projection.js';

function item(message: string, fromPayload = true): HarnessLedgerItem {
  return {
    id: 'error', sequence: 1, source: 'harness', kind: 'error', turnId: null,
    parentItemId: null, textContent: fromPayload ? null : message,
    payloadJson: fromPayload ? JSON.stringify({ failure: { message } }) : null,
    contentSha256: null, createdAt: 1, contentBlocks: [], contentBlocksTruncated: false,
  };
}

test.each([
  'Failed to read /Users/alex/.config/provider/auth.json: permission denied',
  'EACCES: permission denied, open /home/alex/.config/auth.json',
  'spawn /opt/private/bin/agent ENOENT',
  'Error: failed to launch C:\\Users\\alex\\agent.exe',
  'IO error (os error 13) while loading credentials',
])('maps local IO and launch diagnostics to reviewed recovery copy: %s', message => {
  expect(harnessErrorMessage(item(message))).toBe('This coding task could not finish.');
});

test.each([
  ['Billing is required. Update your card at https://vendor.example/billing.',
    'Billing is required. Update your card at https://vendor.example/billing.'],
  ['Usage quota exceeded for this account. Try again tomorrow.',
    'Usage quota exceeded for this account. Try again tomorrow.'],
  ['The selected model is unavailable on your plan. Choose another model.',
    'The selected model is unavailable on your plan. Choose another model.'],
  ['Quota exceeded for api_key=sk-secret12345678901234567890. Check your plan.',
    'Quota exceeded for api_key=[redacted]. Check your plan.'],
  ['Billing required for Bearer abcdefghijklmnopqrstuvwxyz123. Update your card.',
    'Billing required for Bearer [redacted]. Update your card.'],
  ['Quota exceeded for /Users/alex/account.json. Check your plan.',
    'Quota exceeded for [path]. Check your plan.'],
  ['Quota exceeded for C:\\Users\\alex\\account.json. Check your plan.',
    'Quota exceeded for [path]. Check your plan.'],
  ['Quota exceeded for token=abc123abc123abc123abc123. Check your plan.',
    'Quota exceeded for token=[redacted]. Check your plan.'],
  ['Quota exceeded for ghu_abcdefghijklmnopqrstuvwxyz123456. Check your plan.',
    'Quota exceeded for [redacted]. Check your plan.'],
])('preserves actionable guidance after redaction: %s', (message, expected) => {
  expect(harnessErrorMessage(item(message))).toBe(expected);
  expect(harnessErrorMessage(item(message, false))).toBe(expected);
});
