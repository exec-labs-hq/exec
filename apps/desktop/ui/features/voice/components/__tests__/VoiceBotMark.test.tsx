import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';
import { VoiceHuddleDock } from '../VoiceHuddleDock.js';
import type { CompanionDestination } from '../../../../platform/tauri/companion.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const bot: CompanionDestination = { id: 'personal:a', name: 'Research', kind: 'bot', appearance: 'coral' };
const project: CompanionDestination = { id: 'project:p', name: 'Exec', kind: 'project' };
const fresh: CompanionDestination = { id: 'tasks', name: 'New bot', kind: 'new_bot' };

async function show(mode: 'floating' | 'expanded' | 'collapsed', choice: CompanionDestination, muted = false) {
  const common = { state: 'listening' as const, muted, destinationLabel: choice.name,
    talk: { handsFree: true, unheard: false }, onMuteChange: vi.fn(), onEnd: vi.fn() };
  await act(async () => root.render(mode === 'floating'
    ? <VoiceCallPill {...common} movesWindow destinationChoice={choice} picker={{ open: false, onToggle: vi.fn() }} />
    : <VoiceHuddleDock {...common} choices={[choice, ...[bot, project, fresh].filter(item => item.id !== choice.id)]} selectedPlaceId={choice.id}
      collapsed={mode === 'collapsed'} onExpandSidebar={vi.fn()} onChoose={vi.fn()} />));
}

test('the floating mascot and hands-free ring fit inside a padded slot', async () => {
  await show('floating', bot);
  const avatar = host.querySelector('.bot-avatar');
  expect(avatar?.getAttribute('width')).toBe('28');
  expect(avatar?.parentElement?.classList).toContain('size-8');
  expect(avatar?.parentElement?.classList).toContain('mx-1');
  expect(avatar?.parentElement?.querySelector('[data-testid=voice-lock]')).not.toBeNull();
});

for (const mode of ['floating', 'expanded', 'collapsed'] as const) {
  test(`${mode}: the selected bot owns the animated mark and keeps hands-free cues`, async () => {
    await show(mode, bot);
    const avatar = host.querySelector('.bot-avatar');
    expect(avatar?.getAttribute('data-preset')).toBe('coral');
    expect(avatar?.querySelector('.pill-loader-eye-left')).not.toBeNull();
    expect(avatar?.querySelector('.pill-loader-eye-right')).not.toBeNull();
    expect(host.querySelectorAll('.bot-avatar')).toHaveLength(1);
    expect(host.querySelector('[data-testid=voice-lock]')).not.toBeNull();
    const picker = host.querySelector('[data-testid=destination-picker]');
    if (mode !== 'collapsed') {
      expect(picker?.textContent).toContain('Research');
      expect(picker?.querySelectorAll('svg')).toHaveLength(1); // Disclosure only.
    }
    await show(mode, bot, true);
    expect(host.querySelector('.bot-avatar')?.getAttribute('data-preset')).toBe('coral');
    await show(mode, { ...bot, id: 'personal:b', appearance: 'violet' });
    expect(host.querySelector('.bot-avatar')?.getAttribute('data-preset')).toBe('violet');
  });

  test(`${mode}: projects and unconfigured new bots keep the original animated face`, async () => {
    for (const choice of [project, fresh]) {
      await show(mode, choice);
      expect(host.querySelector('.bot-avatar')).toBeNull();
      expect(host.querySelector('.pill-loader-head')).not.toBeNull();
      const picker = host.querySelector('[data-testid=destination-picker]');
      if (mode !== 'collapsed') expect(picker?.querySelectorAll('svg')).toHaveLength(1);
    }
  });
}
