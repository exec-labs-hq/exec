import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPillContainer } from '../VoiceCallPillContainer.js';
import type { PersonalBotIdentityResult } from '../../../../platform/tauri/harness/personal-identity.js';
import type { VoiceDestination } from '../../model/destination.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  sync: vi.fn(async (_value: unknown) => undefined),
  last: null as { harnessId: string; modelId: string | null } | null,
  saved: vi.fn(async (_id: string): Promise<unknown> => null),
  items: [] as Array<{ harnessId: string; displayName: string; models: Array<{ id: string; displayName: string }> }>,
  action: null as ((action: string) => void) | null,
  choose: null as ((pick: { kind: string; id: string }) => void) | null,
  picked: vi.fn(),
  agentPicked: vi.fn(),
  load: vi.fn(async (_harnessId: string): Promise<unknown[]> => []),
  opened: vi.fn(),
  personal: vi.fn(async (_id: string): Promise<PersonalBotIdentityResult> => ({ok:false,code:'unavailable'})),
  personalPage: vi.fn(async () => ({ items: [] as unknown[], nextCursor: null as string | null })),
}));
vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: native.items }),
  formatHarnessName: (id: string) => id,
  readLastChatAgent: () => native.last,
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.sync,
  onCompanionAction: async (handler: (action: string) => void) => { native.action = handler; return () => undefined; },
  onCompanionChoose: async (handler: (pick: { kind: string; id: string }) => void) => { native.choose = handler; return () => undefined; },
}));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: (id: string) => native.saved(id) }));

vi.mock('../../../../platform/tauri/harness/personal-identity.js', () => ({ harnessPersonalIdentityGet: native.personal, harnessPersonalIdentityUpdate: vi.fn(), harnessPersonalDestinationPage: native.personalPage }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  vi.clearAllMocks();
  // The chosen effort is shared process-wide, so every test starts from the model's own default.
  (await import('../../../conversations/composer/runtime/useModelEffort.js')).setModelEffort('sonnet', 'medium');
  native.items = [];
  native.last = null;
  native.saved.mockImplementation(async () => null);
  native.personalPage.mockResolvedValue({ items: [], nextCursor: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  document.getElementById('sidebar-voice-dock')?.remove();
  localStorage.removeItem('exec.voice.floatingWidget');
  vi.restoreAllMocks();
});

const offered = [{ id: 'tasks', name: 'New bot', kind: 'new_bot' }, { id: 'project:r', name: 'vox', kind: 'project' }];
const projects = [
  { repositoryId: 'r', repositoryName: 'vox', threadId: 't1' },
  { repositoryId: 'z', repositoryName: 'api', threadId: null },
];

async function show(
  sessionState: 'listening' | 'idle',
  extra: {
    tasks?: { openTask: { harnessId: string; modelId: string | null } | null; home: { harnessId: string; modelId: string | null } | null };
    pick?: { harnessId: string; modelId: string | null };
    destination?: VoiceDestination;
    accountId?: string;
    sidebarOpen?: boolean;
    overlayCovered?: boolean;
    onExpandSidebar?: () => void;
  } = {},
): Promise<void> {
  await act(async () => {
    root.render(<VoiceCallPillContainer
      accountId={extra.accountId} sessionState={sessionState} muted={false} destination={extra.destination ?? { kind: 'tasks' }} projects={projects}
      onChooseDestination={native.picked} onChooseAgent={native.agentPicked} loadModels={native.load as never} onOpenConsole={native.opened}
      open={null} openChatAgent={null} agentPick={extra.pick ?? null} tasksAgent={extra.tasks ?? { openTask: null, home: null }} lesson={null}
      {...(extra.sidebarOpen === undefined ? {} : { sidebarOpen: extra.sidebarOpen })}
      {...(extra.overlayCovered === undefined ? {} : { overlayCovered: extra.overlayCovered })}
      {...(extra.onExpandSidebar === undefined ? {} : { onExpandSidebar: extra.onExpandSidebar })}
      onStopLesson={() => undefined} onMuteChange={() => undefined} onEnd={() => undefined}
    />);
  });
}

test('Baymax floats when there is no sidebar to dock in', async () => {
  await show('listening');
  expect(native.sync).toHaveBeenLastCalledWith({ sessionState: 'listening', muted: false, destination: 'New bot', choices: offered, selected: 'tasks' });
  expect(host.textContent).toBe('');
});

test('returning to idle hides the same floating pill', async () => {
  await show('listening');
  await show('idle');
  expect(native.sync).toHaveBeenLastCalledWith(null);
});

const codex = { harnessId: 'codex', displayName: 'Codex', capabilities: { modelSelection: 'new_session' }, models: [{ id: 'gpt-5', displayName: 'GPT-5' }, { id: 'o3', displayName: 'o3' }] };

test('the resolved harness and model are sent for Tasks and for a project, and the model falls back with the harness', async () => {
  native.items = [codex];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'codex', modelId: 'gpt-5' } } });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({
    sessionState: 'listening', muted: false, destination: 'New bot', choices: offered, selected: 'tasks',
    agent: { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' },
  }));
  await show('listening', { destination: { kind: 'project', repositoryId: 'r', repositoryName: 'vox' }, pick: { harnessId: 'codex', modelId: 'o3' } });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({
    destination: 'vox - Codex', agent: expect.objectContaining({ modelId: 'o3', modelName: 'o3' }),
  }));
  await show('listening', { pick: { harnessId: 'codex', modelId: 'retired' } });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({ agent: { harnessId: 'codex', harnessName: 'Codex' } }));
});

test('an unavailable or unknown agent is not drawn as a default', async () => {
  native.items = [codex];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'gone', modelId: 'x' } } });
  const sent = native.sync.mock.lastCall?.[0] as Record<string, unknown>;
  expect('agent' in sent).toBe(false);
});

const pi = { harnessId: 'pi', displayName: 'Pi', capabilities: { modelSelection: 'new_session' }, models: [{ id: 'claude-sonnet-4', displayName: 'Claude Sonnet 4' }] };

test('Tasks shows its home agent until an explicit call pick changes subsequent work', async () => {
  native.items = [codex, pi];
  await show('listening', {
    tasks: { openTask: null, home: { harnessId: 'pi', modelId: 'claude-sonnet-4' } },
  });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({
    destination: 'New bot', agent: { harnessId: 'pi', harnessName: 'Pi', modelId: 'claude-sonnet-4', modelName: 'Claude Sonnet 4' },
  }));
  await show('listening', {
    pick: { harnessId: 'codex', modelId: 'gpt-5' },
    tasks: { openTask: null, home: { harnessId: 'pi', modelId: 'claude-sonnet-4' } },
  });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({
    destination: 'New bot', agent: { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' },
  }));
});

test('browsing an open bot does not replace the New bot agent', async () => {
  native.items = [codex, pi];
  await show('listening', { tasks: { openTask: { harnessId: 'codex', modelId: null }, home: { harnessId: 'pi', modelId: 'claude-sonnet-4' } } });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({ agent: { harnessId: 'pi', harnessName: 'Pi', modelId: 'claude-sonnet-4', modelName: 'Claude Sonnet 4' } }));
});

const project = { kind: 'project' as const, repositoryId: 'r', repositoryName: 'vox' };
const agentOf = (): unknown => (native.sync.mock.lastCall?.[0] as { agent?: unknown }).agent;

test('a project with nothing named claims no agent until its saved lookup answers, and never on failure', async () => {
  native.items = [codex, pi];
  native.last = { harnessId: 'codex', modelId: 'gpt-5' };
  let answer: (value: unknown) => void = () => undefined;
  native.saved.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await show('listening', { destination: project });
  expect(agentOf()).toBeUndefined();
  await act(async () => { answer({ harnessId: 'pi', modelId: 'claude-sonnet-4' }); });
  expect(agentOf()).toEqual(expect.objectContaining({ harnessId: 'pi', modelId: 'claude-sonnet-4' }));
  native.saved.mockImplementation(async () => { throw new Error('read failed'); });
  await show('idle');
  await show('listening', { destination: { ...project, repositoryId: 'other' } });
  expect(agentOf()).toBeUndefined();
});

test('switching destination never shows the previous project\'s saved agent', async () => {
  native.items = [codex, pi];
  native.saved.mockImplementation(async (id: string) => (id === 'a' ? { harnessId: 'pi', modelId: null } : new Promise(() => undefined)));
  await show('listening', { destination: { ...project, repositoryId: 'a' } });
  expect(agentOf()).toEqual(expect.objectContaining({ harnessId: 'pi' }));
  await show('listening', { destination: { ...project, repositoryId: 'b' } });
  expect(agentOf()).toBeUndefined();
});

test('an explicit pick resolves at once without waiting for the saved lookup', async () => {
  native.items = [codex];
  native.saved.mockImplementation(() => new Promise(() => undefined));
  await show('listening', { destination: project, pick: { harnessId: 'codex', modelId: 'gpt-5' } });
  expect(agentOf()).toEqual(expect.objectContaining({ harnessId: 'codex', modelId: 'gpt-5' }));
});

test('the last-used agent is read fresh, so a change shows without any other input changing', async () => {
  native.items = [codex, pi];
  native.last = { harnessId: 'codex', modelId: 'gpt-5' };
  await show('listening', { tasks: { openTask: null, home: null } });
  expect(agentOf()).toEqual(expect.objectContaining({ harnessId: 'codex' }));
  native.last = { harnessId: 'pi', modelId: 'claude-sonnet-4' };
  await show('listening', { tasks: { openTask: null, home: null } });
  expect(agentOf()).toEqual(expect.objectContaining({ harnessId: 'pi', modelId: 'claude-sonnet-4' }));
});

test('Tasks and the projects with somewhere to send work are offered, with the current place marked', async () => {
  await show('listening', { destination: { kind: 'project', repositoryId: 'r', repositoryName: 'vox' } });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({ choices: offered, selected: 'project:r' }));
});

test('a place picked on the pill becomes that destination, and an id that was never offered does nothing', async () => {
  await show('listening');
  native.choose?.({ kind: 'place', id: 'project:r' });
  native.choose?.({ kind: 'place', id: 'project:z' });
  native.choose?.({ kind: 'place', id: 'project:missing' });
  native.choose?.({ kind: 'place', id: 'tasks' });
  expect(native.picked.mock.calls).toEqual([
    [{ kind: 'project', repositoryId: 'r', repositoryName: 'vox' }],
    [{ kind: 'tasks' }],
  ]);
});

test('Open Exec on the pill is passed on, and nothing is offered when there is only Tasks', async () => {
  await show('listening');
  native.action?.('open_console');
  expect(native.opened).toHaveBeenCalledTimes(1);
  await act(async () => {
    root.render(<VoiceCallPillContainer
      sessionState="listening" muted={false} destination={{ kind: 'tasks' }} projects={[]}
      onChooseDestination={native.picked} onChooseAgent={native.agentPicked} loadModels={native.load as never} onOpenConsole={native.opened}
      open={null} openChatAgent={null} agentPick={null} tasksAgent={{ openTask: null, home: null }} lesson={null}
      onStopLesson={() => undefined} onMuteChange={() => undefined} onEnd={() => undefined}
    />);
  });
  expect(native.sync).toHaveBeenLastCalledWith({ sessionState: 'listening', muted: false, destination: 'New bot', choices: [offered[0]], selected: 'tasks' });
});

function mountDockSlot(): HTMLDivElement {
  const slot = document.createElement('div');
  slot.id = 'sidebar-voice-dock';
  document.body.append(slot);
  return slot;
}

test('a live call docks in the focused Console sidebar with the floating widget on, which is the default', async () => {
  expect(localStorage.getItem('exec.voice.floatingWidget')).toBeNull();
  const slot = mountDockSlot();
  await show('listening');
  expect(slot.querySelector('[data-testid="voice-huddle-dock"]')).not.toBeNull();
  expect(native.sync).toHaveBeenLastCalledWith(null);
});

test('docks in the focused sidebar on call start, floats when blurred or covered, and re-docks on open_console', async () => {
  const slot = mountDockSlot();
  const onExpandSidebar = vi.fn();
  await show('listening', { onExpandSidebar });
  expect(onExpandSidebar).toHaveBeenCalledTimes(1);
  expect(native.sync).toHaveBeenLastCalledWith(null);
  expect(slot.querySelector('[data-testid="voice-huddle-dock"]')).not.toBeNull();

  await act(async () => { window.dispatchEvent(new Event('blur')); });
  expect(slot.querySelector('[data-testid="voice-huddle-dock"]')).toBeNull();
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({ sessionState: 'listening' }));

  onExpandSidebar.mockClear();
  await act(async () => { native.action?.('open_console'); });
  expect(onExpandSidebar).toHaveBeenCalledTimes(1);
  expect(native.opened).toHaveBeenCalledTimes(1);
  expect(native.sync).toHaveBeenLastCalledWith(null);
  expect(slot.querySelector('[data-testid="voice-huddle-dock"]')).not.toBeNull();

  await show('listening', { onExpandSidebar, overlayCovered: true });
  expect(slot.querySelector('[data-testid="voice-huddle-dock"]')).toBeNull();
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({ sessionState: 'listening' }));
});

test('the main collapsed status control expands the sidebar to show the complete Voice controls', async () => {
  const slot = mountDockSlot();
  const onExpandSidebar = vi.fn();
  await show('listening', { sidebarOpen: false, onExpandSidebar });
  expect(slot.querySelector('[data-testid="voice-huddle-collapsed"]')).not.toBeNull();
  onExpandSidebar.mockClear();
  expect(slot.querySelector('[data-testid="destination-picker"]')).toBeNull();
  expect(slot.querySelector('.pill-loader-head')).not.toBeNull();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="voice-huddle-expand"]')?.click();
  });
  expect(onExpandSidebar).toHaveBeenCalledTimes(1);
});


test('an explicit offscreen bot shows its canonical avatar and bound agent while another bot is browsed', async () => {
  native.items = [codex, pi];
  native.personal.mockResolvedValue({ok:true,identity:{conversationId:'a',scopeId:'personal',title:'Research',appearance:{preset:'coral',isDefault:false},harnessId:'codex',modelId:'gpt-5'}});
  await show('listening', {accountId:'account',destination:{kind:'tasks',conversationId:'a'},tasks:{openTask:{harnessId:'pi',modelId:null},home:{harnessId:'pi',modelId:null}}});
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({destination:'Research', selected:'personal:a',agent:expect.objectContaining({harnessId:'codex',modelId:'gpt-5'}),choices:expect.arrayContaining([expect.objectContaining({id:'personal:a',kind:'bot',appearance:'coral'})])}));
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gpt-5',
    models: expect.arrayContaining([expect.objectContaining({ id: 'gpt-5', name: 'GPT-5' }), expect.objectContaining({ id: 'o3' })]) }));
  await act(async () => native.choose?.({kind:'agent',id:'pi'}));
  expect(native.agentPicked).toHaveBeenCalledExactlyOnceWith({ harnessId: 'pi', modelId: null });
  expect(native.picked).not.toHaveBeenCalled();
});
