import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useConsoleVoiceDestination } from '../useConsoleVoiceDestination.js';
const ports = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock('../voice-conversation-owner.js', () => ({ resolveVoiceConversation: ports.resolve }));
vi.mock('../../../../../features/voice/public.js', () => ({
  projectOptions: () => [], useVoiceAdmission: () => vi.fn(),
  useVoiceDestination: () => ({ destination: { kind: 'tasks' }, agentPick: null }),
  withBrief: (text: string) => `voice-brief:${text}`,
}));
let input: Parameters<typeof useConsoleVoiceDestination>[0];
let seen!: ReturnType<typeof useConsoleVoiceDestination>;
let root: ReturnType<typeof createRoot>;
function Probe() { seen = useConsoleVoiceDestination(input); return null; }
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); vi.resetAllMocks();
  input = {
    conversation: {}, project: { resume: vi.fn(async (id: string) => ({ binding: { sessionId: id } })), submit: vi.fn() },
    tasks: { ensureOwned: vi.fn(), submit: vi.fn() },
    root: { currentUser: { id: 'account-a' }, workspace: { repositories: [], threads: [] },
      routeState: { isLive: false }, taskRuntimeState: { activeTaskConversationId: null, taskState: {} }, homeDraft: { homeAgent: {} } },
    workspace: {},
  } as never;
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('a project lesson follow-up uses its captured chat even while Tasks is selected', async () => {
  ports.resolve.mockResolvedValue({ snapshot: { binding: { id: 'lesson-owner' } }, thread: { id: 'project-b' } });
  const admission = await seen.admitToConversation('Why?', 'lesson-owner');
  await admission.submit();
  expect(input.project.resume).toHaveBeenCalledWith('lesson-owner');
  expect(input.project.submit).toHaveBeenCalledWith('voice-brief:Why?', [], 'Why?', { binding: { sessionId: 'lesson-owner' } }, null);
  expect(input.tasks.ensureOwned).not.toHaveBeenCalled();
});

test('account replacement during native lookup cannot prepare or submit the old owner', async () => {
  let resolve!: (value: unknown) => void;
  ports.resolve.mockReturnValue(new Promise(done => { resolve = done; }));
  const result = seen.admitToConversation('Why?', 'lesson-owner').catch(error => error);
  input = { ...input, root: { ...input.root, currentUser: { id: 'account-b' } } } as never;
  await act(async () => root.render(<Probe />));
  resolve({ snapshot: { binding: { id: 'lesson-owner' } }, thread: { id: 'project-b' } });
  expect(await result).toBeInstanceOf(Error);
  expect(input.project.resume).not.toHaveBeenCalled();
  expect(input.project.submit).not.toHaveBeenCalled();
});


test('unmount during native lookup cannot prepare a lesson owner', async () => {
  let resolve!: (value: unknown) => void;
  ports.resolve.mockReturnValue(new Promise(done => { resolve = done; }));
  const result = seen.admitToConversation('Why?', 'lesson-owner').catch(error => error);
  await act(async () => root.unmount());
  resolve({ snapshot: { binding: { id: 'lesson-owner' } }, thread: { id: 'project-b' } });
  expect(await result).toBeInstanceOf(Error);
  expect(input.project.resume).not.toHaveBeenCalled();
});
