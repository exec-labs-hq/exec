import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';

/** A person's message as the transcript's own row type, so the real bubble renders it. */
export function userMessage(id: string, text: string): HarnessLedgerItem {
  return {
    id, sequence: 1, source: 'user', kind: 'user_message', turnId: null, parentItemId: null,
    textContent: text, payloadJson: null, contentSha256: null, createdAt: 0, contentBlocks: [], contentBlocksTruncated: false,
  };
}
