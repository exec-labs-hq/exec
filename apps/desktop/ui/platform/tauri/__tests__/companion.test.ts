import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), listen: vi.fn() }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

const state = { sessionState: 'listening', muted: false, destination: 'Tasks' };

test('native drag feedback exposes its revision and tracking state through exact wire names', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const dragging = { revision: 1, dragging: true };
  mocks.invokeFinite.mockResolvedValue(dragging);
  mocks.listen.mockResolvedValue(() => undefined);
  const { companionDragFeedback, onCompanionDragFeedback } = await import('../companion.js');
  await expect(companionDragFeedback()).resolves.toEqual(dragging);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('companion_drag_feedback');
  const seen = vi.fn();
  await onCompanionDragFeedback(seen);
  const [event, handler] = mocks.listen.mock.calls[0] as [string, (event: { payload: unknown }) => void];
  expect(event).toBe('companion://drag');
  handler({ payload: dragging });
  handler({ payload: { revision: 2, dragging: false } });
  expect(seen.mock.calls).toEqual([[dragging], [{ revision: 2, dragging: false }]]);
});

test('corner geometry has its own typed native query and event, independent of call state', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue('top-left');
  mocks.listen.mockResolvedValue(() => undefined);
  const { companionCorner, companionDrag, onCompanionCorner } = await import('../companion.js');
  await expect(companionCorner()).resolves.toBe('top-left');
  const receive = vi.fn();
  await onCompanionCorner(receive);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('companion_corner');
  await companionDrag();
  expect(mocks.invokeFinite).toHaveBeenCalledWith('companion_drag');
  const [event, handler] = mocks.listen.mock.calls[0] as [string, (event: { payload: string }) => void];
  expect(event).toBe('companion://corner');
  handler({ payload: 'bottom-left' });
  expect(receive).toHaveBeenCalledWith('bottom-left');
});

test('the pill is driven through the three native commands with their exact wire names', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const { companionSync, companionState, companionAct } = await import('../companion.js');
  await companionSync(state);
  await companionSync(null);
  await companionSync(null, true);
  await companionState();
  await companionAct('open_console');
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['companion_sync', { state }],
    ['companion_sync', { state: null }],
    ['companion_sync', { state: null, launcher: true }],
    ['companion_state'],
    ['companion_action', { action: 'open_console' }],
  ]);
});

test('listeners receive the payload of the matching event and nothing else', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.listen.mockImplementation(async () => () => undefined);
  const { onCompanionState, onCompanionAction } = await import('../companion.js');
  const seenState = vi.fn();
  const seenAction = vi.fn();
  await onCompanionState(seenState);
  await onCompanionAction(seenAction);
  const [[stateEvent, stateHandler], [actionEvent, actionHandler]] = mocks.listen.mock.calls as
    [[string, (event: { payload: unknown }) => void], [string, (event: { payload: unknown }) => void]];
  expect([stateEvent, actionEvent]).toEqual(['companion://state', 'companion://action']);
  stateHandler({ payload: state });
  stateHandler({ payload: null });
  actionHandler({ payload: 'end' });
  expect(seenState.mock.calls).toEqual([[state], [null]]);
  expect(seenAction.mock.calls).toEqual([['end']]);
});

test('in a plain browser nothing is sent or listened to', async () => {
  const { companionSync, companionState, companionAct, companionChoose, companionMenu, onCompanionState, onCompanionChoose } = await import('../companion.js');
  await companionSync(state);
  await expect(companionState()).resolves.toBeNull();
  await companionAct('end');
  await companionChoose('place', 'tasks');
  await expect(companionMenu(100)).resolves.toBe('below');
  await (await onCompanionState(vi.fn()))();
  await (await onCompanionChoose(vi.fn()))();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.listen).not.toHaveBeenCalled();
});

test('choosing a place and sizing the menu use their exact wire names, and the side comes back as the shell said', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue('above');
  const { companionChoose, companionMenu, companionMenuSide } = await import('../companion.js');
  await companionChoose('place', 'project:1');
  await companionChoose('agent', 'pi');
  await companionChoose('model', 'm1');
  await companionChoose('effort', 'high');
  await expect(companionMenu(240)).resolves.toBe('above');
  await expect(companionMenuSide(120)).resolves.toBe('above');
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['companion_choose', { kind: 'place', id: 'project:1' }],
    ['companion_choose', { kind: 'agent', id: 'pi' }],
    ['companion_choose', { kind: 'model', id: 'm1' }],
    ['companion_choose', { kind: 'effort', id: 'high' }],
    ['companion_menu', { extra: 240 }],
    ['companion_menu_side', { extra: 120 }],
  ]);
});

test('a click outside the pill reaches it as a bare dismiss', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.listen.mockImplementation(async () => () => undefined);
  const { onCompanionDismiss } = await import('../companion.js');
  const seen = vi.fn();
  await onCompanionDismiss(seen);
  const [[event, handler]] = mocks.listen.mock.calls as [[string, (event: { payload: unknown }) => void]];
  expect(event).toBe('companion://dismiss');
  handler({ payload: null });
  expect(seen.mock.calls).toEqual([[]]);
});

test('a pick made on the pill reaches the Console as its kind and id alone', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.listen.mockImplementation(async () => () => undefined);
  const { onCompanionChoose } = await import('../companion.js');
  const seen = vi.fn();
  await onCompanionChoose(seen);
  const [[event, handler]] = mocks.listen.mock.calls as [[string, (event: { payload: unknown }) => void]];
  expect(event).toBe('companion://choose');
  handler({ payload: { kind: 'model', id: 'm1' } });
  expect(seen.mock.calls).toEqual([[{ kind: 'model', id: 'm1' }]]);
});
