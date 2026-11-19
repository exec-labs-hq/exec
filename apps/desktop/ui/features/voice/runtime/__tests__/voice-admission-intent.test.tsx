import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useVoiceAdmission } from '../useVoiceAdmission.js';
import type { VoiceDestination } from '../../model/destination.js';

const mocks = vi.hoisted(() => ({ admit: vi.fn() }));
vi.mock('../voice-admission.js', async importOriginal => ({
  ...await importOriginal<typeof import('../voice-admission.js')>(), admitVoiceRequest: mocks.admit,
}));
vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: [] }), readLastChatAgent: () => null, formatHarnessName: (id: string) => id,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Array<ReturnType<typeof createRoot>> = [];
afterEach(async () => {
  await act(async () => { roots.splice(0).forEach(root => root.unmount()); });
  vi.clearAllMocks();
});

test('queued speech keeps the destination and agent captured when the transcript arrived', async () => {
  const root = createRoot(document.createElement('div')); roots.push(root);
  let destination: VoiceDestination = { kind: 'project', repositoryId: 'a', repositoryName: 'A' };
  let pick = { harnessId: 'pi', modelId: null as string | null };
  let admit!: ReturnType<typeof useVoiceAdmission>;
  function Probe() {
    admit = useVoiceAdmission({
      destination, tasks: { scopeId: 'scope', homeAgent: null, openTask: null, ensure: vi.fn(), submit: vi.fn() },
      project: null, other: { projects: [], pick, loadSaved: vi.fn(), start: vi.fn(), submit: vi.fn() },
    });
    return null;
  }
  mocks.admit.mockImplementation(async () => ({ sessionId: 'owner', submit: async () => undefined }));
  await act(async () => root.render(<Probe />));
  const first = await admit('first');
  const queued = admit('queued for A');
  destination = { kind: 'project', repositoryId: 'b', repositoryName: 'B' };
  pick = { harnessId: 'codex', modelId: 'model-b' };
  await act(async () => root.render(<Probe />));
  await first.submit(); await queued;
  expect(mocks.admit.mock.calls[1]?.[0]).toMatchObject({
    destination: { repositoryId: 'a' }, other: { pick: { harnessId: 'pi', modelId: null } },
  });
});
