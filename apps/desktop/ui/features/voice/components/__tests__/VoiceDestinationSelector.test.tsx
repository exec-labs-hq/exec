import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const choices = [
  { id: 'personal:a', name: 'Research', kind: 'bot' as const, appearance: 'coral' as const },
  { id: 'project:p', name: 'Exec', kind: 'project' as const },
];

test('the exact bot remains selectable during an unheard-speech hint without opening or dragging Exec', async () => {
  const toggle = vi.fn();
  const open = vi.fn();
  const drag = vi.fn(async () => undefined);
  await act(async () => root.render(<VoiceCallPill state="listening" muted={false} destinationLabel="Research"
    destinationChoice={choices[0]} movesWindow picker={{open:false,onToggle:toggle}}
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

test('the selected bot has a readable destination chip instead of a cramped circular status mark', async () => {
  await act(async () => root.render(<VoiceCallPill state="listening" muted={false} destinationLabel="Research"
    destinationChoice={choices[0]} picker={{open:false,onToggle:vi.fn()}}
    talk={{handsFree:true,unheard:false}} onMuteChange={vi.fn()} onEnd={vi.fn()} />));
  const picker = host.querySelector('[data-testid=destination-picker]');
  expect(picker?.textContent).toContain('Research');
  expect(picker?.className).not.toContain('size-10');
  expect(picker?.querySelector('[data-testid=voice-lock]')).toBeNull();
  expect(host.querySelector('[data-testid=destination]')).toBeNull();
});
