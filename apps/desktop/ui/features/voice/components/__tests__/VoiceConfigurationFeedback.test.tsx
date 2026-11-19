import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';
import { VoiceHuddleDock } from '../VoiceHuddleDock.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const bot = {id:'personal:research',name:'Research partner',kind:'bot' as const,appearance:'blue' as const};
const shared = {state:'ptt_arming' as const,muted:false,destinationLabel:bot.name,
  agent:{harnessId:'codex',harnessName:'Codex',modelId:'gpt-6.2',modelName:'GPT-6.2'},
  onMuteChange:()=>undefined,onEnd:()=>undefined};
type Surface = 'floating'|'expanded'|'collapsed';
async function render(surface: Surface, feedback: {configurationPending?:boolean;configurationError?:string}) {
  await act(async () => root.render(surface === 'floating'
    ? <VoiceCallPill {...shared} {...feedback} destinationChoice={bot} movesWindow />
    : <VoiceHuddleDock {...shared} {...feedback} choices={[bot]} selectedPlaceId={bot.id} collapsed={surface === 'collapsed'}
      onExpandSidebar={()=>undefined} onChoose={()=>undefined} />));
}

for (const surface of ['floating','expanded','collapsed'] as const) {
  test(`${surface}: switching feedback keeps the same bot and last known engine`, async () => {
    await render(surface,{configurationPending:true});
    expect(host.querySelector('[role=status]')?.textContent).toContain('Changing agent...');
    expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain(bot.name);
    expect(host.querySelector('[data-preset=blue]')).not.toBeNull();
    expect(host.querySelector('[data-testid=voice-lock-ring]')).not.toBeNull();
    if (surface !== 'collapsed') {
      expect(host.querySelector('[data-testid=agent-icons]')?.getAttribute('aria-label')).toContain('Codex');
      expect(host.querySelector('[data-testid=model-label]')?.getAttribute('aria-label')).toContain('GPT-6.2');
      expect(host.querySelector('[data-testid=agent-picker]')).toBeNull();
      expect(host.querySelector('[data-testid=model-picker]')).toBeNull();
    }
    if (surface === 'floating') expect(host.querySelector('.voice-call-pill')?.className).toContain('h-12');
    if (surface === 'collapsed') expect(host.querySelector('[data-testid=voice-huddle-expand]')?.getAttribute('title')).toContain('Changing agent...');
  });

  test(`${surface}: failed switching has concise copy and accessible full detail`, async () => {
    const configurationError = 'Connect Claude Code in Settings and try again.';
    await render(surface,{configurationError});
    expect(host.querySelector('[role=status]')?.textContent).toContain("Couldn't change agent");
    expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain(configurationError);
    expect(host.querySelector('[title]')?.getAttribute('title')).toContain(configurationError);
    await render(surface,{});
    expect(host.querySelector('[role=status]')?.textContent).not.toContain("Couldn't change agent");
  });
}
