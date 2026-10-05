import { afterEach, expect, test, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));
vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
afterEach(() => { Reflect.deleteProperty(window, '__TAURI_INTERNALS__'); vi.clearAllMocks(); vi.resetModules(); });

test('editing or pausing preserves the saved agent, planning and cleanup choices', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const choices = { harnessId:'codex', modelId:'chosen-model', effort:'high', planPolicy:'none', deleteWorkspaceOnAchieved:false };
  mocks.invokeFinite.mockResolvedValueOnce([{ loopId:'loop', repositoryId:'repo', repositoryName:'Exec', name:'CI', goal:'CI stays green', schedule:{times:['09:00'],weekdays:127,timezone:'UTC'}, state:'enabled',timeLimitSeconds:7200,nextDueAtMs:null,version:2,...choices,planRef:null,completedAtMs:null,pause:null }]);
  const api = await import('../api.js');
  const {draftFromLoop,toScheduleDefinition} = await import('../model/loop-configuration.js');
  const [loop] = await api.loopList();
  mocks.invokeFinite.mockResolvedValue({});
  await api.loopUpdate(loop!.id, loop!.version, toScheduleDefinition(draftFromLoop(loop!)), 'paused');
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('loop_save', expect.objectContaining({ settings:choices }));
});
