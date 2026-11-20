import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import type { VoiceTranscriptPayload } from '../../../../platform/tauri/event-contract.js';
import type { VoiceAdmission } from '../voice-admission-contract.js';
import { useVoiceTranscriptDelivery } from '../useVoiceTranscriptDelivery.js';

const calls = vi.hoisted(() => ({ listener: null as ((payload: VoiceTranscriptPayload) => void) | null, run: vi.fn(), update: vi.fn() }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: async (_: string, listener: typeof calls.listener) => { calls.listener = listener; return () => {}; } }));
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceDelegationUpdate: calls.update }));
vi.mock('../voice-admission.js', () => ({ runAdmittedTurn: calls.run }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Array<ReturnType<typeof createRoot>> = [];
afterEach(async () => { await act(async () => { roots.splice(0).forEach(root => root.unmount()); }); vi.clearAllMocks(); });

test('an older slow admission cannot replace the latest admitted owner used by Open', async () => {
  const root = createRoot(document.createElement('div')); roots.push(root);
  let late!: (value: VoiceAdmission) => void;
  const admit = vi.fn().mockReturnValueOnce(new Promise(resolve => { late = resolve; }))
    .mockResolvedValueOnce({ sessionId: 'newer-bot', submit: async () => undefined });
  const open = vi.fn(); let delivery!: ReturnType<typeof useVoiceTranscriptDelivery>;
  function Probe() {
    delivery = useVoiceTranscriptDelivery({ callLive: true, accountId: 'account-a', admit,
      composerOwnerTab: null, ensureHarnessSession: vi.fn(), submitHarnessText: vi.fn(),
      setComposerSendFailure: vi.fn(), onOpenConversation: open });
    return null;
  }
  calls.run.mockResolvedValue(undefined); calls.update.mockResolvedValue(undefined);
  await act(async () => root.render(<Probe />));
  const say = (id: string) => calls.listener?.({ messageId: id, delegationId: id, text: id, createdAt: 1 });
  await act(async () => { say('older'); say('newer'); });
  const older = (calls.run.mock.calls[0]?.[0] as { admit: () => Promise<VoiceAdmission> }).admit();
  await (calls.run.mock.calls[1]?.[0] as { admit: () => Promise<VoiceAdmission> }).admit();
  late({ sessionId: 'older-bot', submit: async () => undefined }); await older;
  delivery.openRequest();
  expect(open).toHaveBeenCalledWith('newer-bot');
});
