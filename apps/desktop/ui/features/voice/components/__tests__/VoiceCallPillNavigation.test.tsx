import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const native = vi.hoisted(() => ({ drag: vi.fn(async () => undefined) }));
vi.mock('../../../../platform/tauri/window.js', () => ({ startWindowDragging: native.drag }));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const open = vi.fn();
const mute = vi.fn();
const end = vi.fn();
const stop = vi.fn();
const place = vi.fn();
const agent = vi.fn();
const model = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function show(floating = true): Promise<void> {
  await act(async () => root.render(<VoiceCallPill
    state="speaking" muted={false} destinationLabel="vox - Pi" movesWindow={floating}
    {...(floating ? { onOpenConsole: open } : {})}
    lesson={{ step: 1, total: 2 }} onStopLesson={stop}
    picker={{ open: false, onToggle: place }}
    agent={{ harnessId: 'pi', harnessName: 'Pi' }} agentPicker={{ open: false, onToggle: agent }}
    modelPicker={{ open: false, onToggle: model, modelName: 'Sonnet', effort: null, effortLabel: null, efforts: [] }}
    onMuteChange={mute} onEnd={end}
  />));
}
function body(): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('button[aria-label="Open Exec"]');
  expect(button).not.toBeNull();
  return button!;
}
function pointer(target: HTMLElement, type: string, x: number, y: number, button = 0): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y, button, buttons: type === 'pointerup' ? 0 : 1 }));
}

test('the floating body is one native button behind the content, with no separate open icon', async () => {
  await show();
  const target = body();
  expect(target.title).toBe('Open Exec');
  expect(target.className).toContain('inset-0');
  expect(target.querySelector('button')).toBeNull();
  expect(host.querySelector('[aria-label="Open in Exec"]')).toBeNull();
  expect(host.querySelector('[role=group]')?.hasAttribute('data-tauri-drag-region')).toBe(false);
  await act(async () => target.click());
  expect(open).toHaveBeenCalledTimes(1);
  expect(mute).not.toHaveBeenCalled(); expect(end).not.toHaveBeenCalled();
});

test('every control is a separate target and never opens Exec', async () => {
  await show();
  body();
  const controls = [...host.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b !== body());
  expect(controls).toHaveLength(6);
  for (const control of controls) await act(async () => control.click());
  expect(open).not.toHaveBeenCalled();
  for (const action of [mute, end, stop, place, agent, model]) expect(action).toHaveBeenCalledTimes(1);
});

test('the draggable body keeps a visible neutral keyboard focus outline', async () => {
  await show();
  const classes = body().classList;
  expect(classes.contains('focus-visible:outline')).toBe(true);
  expect(classes.contains('focus-visible:outline-2')).toBe(true);
  expect(classes.contains('focus-visible:outline-foreground')).toBe(true);
  expect(classes.contains('focus-visible:outline-agent')).toBe(false);
});

test('a small pointer movement still opens Exec, but dragging moves only the window', async () => {
  await show();
  const target = body();
  // happy-dom does not implement pointer capture; the browser does.
  target.setPointerCapture = vi.fn();
  await act(async () => {
    pointer(target, 'pointerdown', 10, 10);
    pointer(target, 'pointermove', 12, 11);
    pointer(target, 'pointerup', 12, 11);
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(open).toHaveBeenCalledTimes(1); expect(native.drag).not.toHaveBeenCalled();
  open.mockClear();
  await act(async () => {
    pointer(target, 'pointerdown', 10, 10);
    pointer(target, 'pointermove', 20, 10);
    pointer(target, 'pointermove', 30, 10);
    pointer(target, 'pointerup', 30, 10);
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(native.drag).toHaveBeenCalledTimes(1); expect(open).not.toHaveBeenCalled();
  // Keyboard / assistive activation remains available after a drag.
  await act(async () => target.click());
  expect(open).toHaveBeenCalledTimes(1);
  await act(async () => {
    pointer(target, 'pointerdown', 10, 10);
    pointer(target, 'pointerup', 10, 10);
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(open).toHaveBeenCalledTimes(2);
});

test('the companion can route dragging through its native corner attachment command', async () => {
  const cornerDrag = vi.fn(async () => undefined);
  await act(async () => root.render(<VoiceCallPill state="on_call" muted destinationLabel="Tasks"
    movesWindow onOpenConsole={open} onWindowDrag={cornerDrag} onMuteChange={mute} onEnd={end} />));
  const target = body();
  target.setPointerCapture = vi.fn();
  await act(async () => {
    pointer(target, 'pointerdown', 10, 10);
    pointer(target, 'pointermove', 20, 10);
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(cornerDrag).toHaveBeenCalledTimes(1);
  expect(native.drag).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

test('native drag feedback preserves microphone status and does not open the Console', async () => {
  await act(async () => root.render(<VoiceCallPill state="on_call" muted destinationLabel="Tasks"
    movesWindow dragging onOpenConsole={open} onMuteChange={mute} onEnd={end} />));
  expect(host.querySelector('[role=group]')?.getAttribute('data-dragging')).toBe('true');
  expect(body().classList.contains('cursor-grabbing')).toBe(true);
  expect(host.querySelector('[role=status]')?.textContent).toBe('Muted');
  await act(async () => body().click());
  expect(open).not.toHaveBeenCalled();
  expect(mute).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
});

test.each(['pointercancel', 'lostpointercapture'])('%s cannot start dragging on later movement', async (cancel) => {
  await show();
  const target = body(); target.setPointerCapture = vi.fn();
  await act(async () => {
    pointer(target, 'pointerdown', 10, 10);
    pointer(target, cancel, 10, 10);
    pointer(target, 'pointermove', 30, 10);
  });
  expect(native.drag).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled();
});

test('the inline pill has no body navigation target', async () => {
  await show(false);
  expect(host.querySelector('[aria-label="Open Exec"]')).toBeNull();
  await act(async () => host.querySelector<HTMLElement>('[role=status]')?.click());
  expect(open).not.toHaveBeenCalled();
});
