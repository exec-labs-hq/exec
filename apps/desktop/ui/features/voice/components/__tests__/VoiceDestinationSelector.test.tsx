import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';
import { VoiceHuddleDock } from '../VoiceHuddleDock.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const choices = [
  { id: 'tasks', name: 'New bot', kind: 'new_bot' as const },
  { id: 'personal:a', name: 'Research', kind: 'bot' as const, appearance: 'coral' as const },
  { id: 'project:p', name: 'Exec', kind: 'project' as const },
];

test('the exact bot remains selectable during an unheard-speech hint without opening or dragging Exec', async () => {
  const toggle = vi.fn();
  const open = vi.fn();
  const drag = vi.fn(async () => undefined);
  await act(async () => root.render(<VoiceCallPill state="listening" muted={false} destinationLabel="Research"
    destinationChoice={choices[1]} movesWindow picker={{open:false,onToggle:toggle}}
    talk={{handsFree:false,unheard:true}} onOpenConsole={open} onWindowDrag={drag} onMuteChange={vi.fn()} onEnd={vi.fn()} />));
  const picker = host.querySelector<HTMLButtonElement>('[data-testid=destination-picker]');
  expect(picker).not.toBeNull();
  expect(picker?.querySelector('.bot-avatar')).toBeNull();
  expect(host.querySelector('[data-preset=coral][data-animated=true]')).not.toBeNull();
  expect(host.querySelector('[data-testid=talk-key-hint]')).not.toBeNull();
  await act(async () => picker?.click());
  expect(toggle).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(drag).not.toHaveBeenCalled();
});

test('the main collapsed control expands the sidebar before choosing a bot or project', async () => {
  const choose = vi.fn();
  const expand = vi.fn();
  const show = async (selected: string, collapsed = false) => act(async () => root.render(<VoiceHuddleDock state="listening"
    muted={false} destinationLabel="Research" choices={choices} selectedPlaceId={selected} collapsed={collapsed}
    onExpandSidebar={expand} onChoose={choose} onMuteChange={vi.fn()} onEnd={vi.fn()} />));
  await show('personal:a', true);
  expect(host.querySelector('[data-testid=destination-picker]')).toBeNull();
  expect(host.querySelector('.pill-loader-head')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid=voice-huddle-expand]')?.click());
  expect(expand).toHaveBeenCalledOnce();
  await show('personal:a');
  const picker = host.querySelector<HTMLButtonElement>('[data-testid=destination-picker]');
  expect(picker?.querySelector('.bot-avatar')).toBeNull();
  expect(host.querySelector('[data-preset=coral][data-animated=true]')).not.toBeNull();
  await act(async () => picker?.click());
  const menu = document.querySelector('[data-testid=destination-menu]');
  expect(menu).not.toBeNull();
  expect(host.contains(menu), 'menus must escape the clipped sidebar').toBe(false);
  const project = [...document.querySelectorAll<HTMLButtonElement>('[role=option]')].find(row => row.textContent === 'Exec');
  await act(async () => project?.click());
  expect(choose).toHaveBeenCalledWith({kind:'place',id:'project:p'});
  expect(expand).toHaveBeenCalledOnce();
  await show('project:p');
  expect(host.querySelector('[data-testid=destination-picker] .bot-avatar')).toBeNull();
  expect(host.querySelector('[data-testid=destination-picker] svg')).not.toBeNull();
});

test('the selected bot has a readable destination chip instead of a cramped circular status mark', async () => {
  await act(async () => root.render(<VoiceCallPill state="listening" muted={false} destinationLabel="Research"
    destinationChoice={choices[1]} picker={{open:false,onToggle:vi.fn()}}
    talk={{handsFree:true,unheard:false}} onMuteChange={vi.fn()} onEnd={vi.fn()} />));
  const picker = host.querySelector('[data-testid=destination-picker]');
  expect(picker?.textContent).toContain('Research');
  expect(picker?.className).not.toContain('size-10');
  expect(picker?.querySelector('[data-testid=voice-lock]')).toBeNull();
  expect(host.querySelector('[data-testid=destination]')).toBeNull();
});
