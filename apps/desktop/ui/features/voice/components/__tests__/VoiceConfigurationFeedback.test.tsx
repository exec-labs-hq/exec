import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const bot = {id:'personal:research',name:'Research partner',kind:'bot' as const,appearance:'blue' as const};
const shared = {state:'ptt_arming' as const,muted:false,destinationLabel:bot.name,
  agent:{harnessId:'codex',harnessName:'Codex',modelId:'gpt-6.2',modelName:'GPT-6.2'},
  onMuteChange:()=>undefined,onEnd:()=>undefined};
async function render(feedback: {configurationPending?:boolean;configurationError?:string}) {
  await act(async () => root.render(<VoiceCallPill {...shared} {...feedback} destinationChoice={bot} movesWindow />));
}

test('switching feedback keeps the same bot and last known engine', async () => {
  await render({configurationPending:true});
  expect(host.querySelector('[role=status]')?.textContent).toContain('Changing agent...');
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain(bot.name);
  expect(host.querySelector('[data-preset=blue]')).not.toBeNull();
  expect(host.querySelector('[data-testid=voice-lock-ring]')).not.toBeNull();
  expect(host.querySelector('[data-testid=agent-icons]')?.getAttribute('aria-label')).toContain('Codex');
  expect(host.querySelector('[data-testid=model-label]')?.getAttribute('aria-label')).toContain('GPT-6.2');
  expect(host.querySelector('[data-testid=agent-picker]')).toBeNull();
  expect(host.querySelector('[data-testid=model-picker]')).toBeNull();
  expect(host.querySelector('.voice-call-pill')?.className).toContain('h-26');
});

test('failed switching has concise copy and accessible full detail', async () => {
  const configurationError = 'Connect Claude Code in Settings and try again.';
  await render({configurationError});
  expect(host.querySelector('[role=status]')?.textContent).toContain("Couldn't change agent");
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain(configurationError);
  expect(host.querySelector('[title]')?.getAttribute('title')).toContain(configurationError);
  await render({});
  expect(host.querySelector('[role=status]')?.textContent).not.toContain("Couldn't change agent");
});
