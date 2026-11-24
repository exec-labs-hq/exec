import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';
import type { CompanionDestination } from '../../../../platform/tauri/companion.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const bot: CompanionDestination = { id: 'personal:a', name: 'Research', kind: 'bot', appearance: 'coral' };
const project: CompanionDestination = { id: 'project:p', name: 'Exec', kind: 'project' };

async function show(choice: CompanionDestination, muted = false) {
  await act(async () => root.render(<VoiceCallPill state="listening" muted={muted} destinationLabel={choice.name}
    talk={{ handsFree: true, unheard: false }} onMuteChange={vi.fn()} onEnd={vi.fn()}
    movesWindow destinationChoice={choice} picker={{ open: false, onToggle: vi.fn() }} />));
}

test('the selected bot owns the animated mark and keeps hands-free cues', async () => {
  await show(bot);
  const avatar = host.querySelector('.bot-avatar');
  expect(avatar?.getAttribute('width')).toBe('20');
  expect(avatar?.parentElement?.classList).toContain('size-7');
  expect(avatar?.parentElement?.querySelector('[data-testid=voice-lock]')).not.toBeNull();
  expect(avatar?.getAttribute('data-preset')).toBe('coral');
  expect(avatar?.querySelector('.pill-loader-eye-left')).not.toBeNull();
  expect(avatar?.querySelector('.pill-loader-eye-right')).not.toBeNull();
  expect(host.querySelectorAll('.bot-avatar')).toHaveLength(1);
  const picker = host.querySelector('[data-testid=destination-picker]');
  expect(picker?.textContent).toContain('Research');
  expect(picker?.querySelectorAll('svg')).toHaveLength(1);

  await show(bot, true);
  expect(host.querySelector('.bot-avatar')?.getAttribute('data-preset')).toBe('coral');
  await show({ ...bot, id: 'personal:b', appearance: 'violet' });
  expect(host.querySelector('.bot-avatar')?.getAttribute('data-preset')).toBe('violet');
});

test('projects keep the original animated face', async () => {
  await show(project);
  expect(host.querySelector('.bot-avatar')).toBeNull();
  expect(host.querySelector('.pill-loader-head')).not.toBeNull();
  expect(host.querySelectorAll('[data-testid=destination-picker] svg')).toHaveLength(1);
});
