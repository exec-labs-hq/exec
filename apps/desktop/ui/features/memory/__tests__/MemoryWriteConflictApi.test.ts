import { expect, it, vi } from 'vitest';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { updateMemory } from '../api/client.js';
vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: vi.fn() }));
it('turns the typed conflict into recovery copy without leaking backend details', async () => {
  vi.mocked(invokeFinite).mockRejectedValue({ code: 'conflict', retryable: false,
    message: "Couldn't complete that action. Try again." });
  await expect(updateMemory({ memory_id: 'm1', title: 'Draft', body: 'Draft body',
    scope_kind: 'project', scope_id: 'p1' })).rejects.toThrow(
    'This memory changed. Your draft is kept. Read it again before saving.');
});
