import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useTaskPurpose } from '../runtime/useTaskPurpose.js';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/harness/personal-identity.js', () => ({ harnessPersonalIdentityGet: get }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('known legacy tasks retain their kind and a failed off-page lookup never grants legacy fork behavior', async () => {
  const root = createRoot(document.createElement('div'));
  let purpose: ReturnType<typeof useTaskPurpose>;
  function Probe({ listed, id = 'bot' }: { listed?: 'personal' | null; id?: string }) {
    purpose = useTaskPurpose('account', id, listed); return null;
  }
  try {
    await act(async () => root.render(<Probe listed={null} />));
    expect(purpose).toBeNull(); expect(get).not.toHaveBeenCalled();
    get.mockResolvedValueOnce({ ok: false, code: 'failed' });
    await act(async () => root.render(<Probe />));
    expect(purpose).toBeUndefined();
    get.mockResolvedValueOnce({ ok: true, identity: { conversationId: 'off-page' } });
    await act(async () => root.render(<Probe id="off-page" />));
    expect(purpose).toBe('personal');
  } finally { await act(async () => root.unmount()); }
});
