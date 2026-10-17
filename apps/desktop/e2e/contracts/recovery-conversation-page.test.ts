import { describe, expect, test } from 'vitest';
import type { HarnessConversationSnapshot } from '../../ui/entities/harness/model/conversation.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { recoveryConversationPage, recoveryConversationTail } from '../host/recovery-conversation-page.js';
import { seedRecoveryScaleConversation } from '../specs/recovery-scale-seed.js';

describe('native conversation page projection', () => {
  test('limits latest/older/forward pages without changing the source ledger', async () => {
    const host = new PlaywrightTauriHost();
    try {
      const source = await seedRecoveryScaleConversation(host);
      expect(source.items).toHaveLength(2400);
      const latest = recoveryConversationTail(source);
      expect(latest.items).toHaveLength(1000);
      expect(latest.items[0]!.sequence).toBe(1401);
      expect(latest.items.at(-1)!.sequence).toBe(2400);
      expect(latest.turns).toHaveLength(500);
      const older = recoveryConversationPage(source, { before_sequence: 1401, limit: 200 });
      expect(older.items).toHaveLength(200);
      expect(older.items[0]!.sequence).toBe(1201);
      expect(older.items.at(-1)!.sequence).toBe(1400);
      expect(older.turns).toHaveLength(100);
      const nullCursor = recoveryConversationPage(source, { before_sequence: null, limit: 200 });
      expect(nullCursor.items[0]!.sequence).toBe(1);
      expect(nullCursor.items.at(-1)!.sequence).toBe(200);
      expect(recoveryConversationPage(source, { before_sequence: 2401, limit: 5000 }).items).toHaveLength(500);
      const forward = recoveryConversationPage(source, { after_sequence: 2300, limit: 5000 });
      expect(forward.items).toHaveLength(100);
      expect(forward.items[0]!.sequence).toBe(2301);
      expect(() => recoveryConversationPage(source, { before_sequence: 4, after_sequence: 1 })).toThrow();
      expect(source.items).toHaveLength(2400);
      expect((await host.invoke('console', 'harness_conversation_open', {}) as HarnessConversationSnapshot).items).toHaveLength(1000);
    } finally { await host.dispose(); }
  });
});
