import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const agent = { harnessId: 'codex', harnessName: 'Codex' };
const model = { open: false, onToggle: vi.fn(), modelName: 'GPT-5', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], effort: 'low', effortLabel: 'Low' };
const show = async (props: Partial<Parameters<typeof VoiceCallPill>[0]> = {}): Promise<void> => {
  await act(async () => {
    root.render(<VoiceCallPill state="listening" muted={false} destinationLabel="Tasks" onMuteChange={vi.fn()} onEnd={vi.fn()} {...props} />);
  });
};
const pill = (): Element => host.querySelector('[role=group]')!;
const classes = (element: Element): string[] => element.className.split(/\s+/);

// Measured in the real floating window: a content-sized pill was 322 to 408 px wide depending on the state
// word, so the End button moved 41 px and every control slid under the pointer when the state changed.
test('in its own window the pill fills the window, so the controls keep their place whatever the state says', async () => {
  await show({ movesWindow: true });
  expect(classes(pill())).toContain('w-full');
  expect(classes(pill())).not.toContain('shrink-0');
});

test('anywhere else the pill keeps its natural width, so it never stretches across a page', async () => {
  await show({ movesWindow: false });
  expect(classes(pill())).toContain('shrink-0');
  expect(classes(pill())).not.toContain('w-full');
});

test('the tools sit together after the status without a separate open icon', async () => {
  await show({ agent, agentPicker: { open: false, onToggle: vi.fn() }, modelPicker: model, onOpenConsole: vi.fn(), movesWindow: true });
  const tools = host.querySelector('[data-testid=pill-tools]')!;
  const config = host.querySelector('[data-testid=pill-config]')!;
  expect(config.parentElement).toBe(tools);
  expect(config.querySelector('[data-testid=agent-picker]')).not.toBeNull();
  expect(config.querySelector('[data-testid=model-picker]')).not.toBeNull();
  expect(tools.querySelector('[aria-label="Open in Exec"]')).toBeNull();
  expect(host.querySelector('[aria-label="Open Exec"]')).not.toBeNull();
  expect(tools.previousElementSibling?.querySelector('[role=status]')).not.toBeNull();
  // The agent and model stay together as a compact pair with uniform 4px spacing matching the call controls.
  expect(tools.className).toContain('gap-1');
  expect(config.className).toContain('gap-1');
});

test('with nothing to choose and no Console to open, the tools leave no empty gap behind', async () => {
  await show({});
  const tools = host.querySelector('[data-testid=pill-tools]')!;
  expect(tools.children).toHaveLength(1);
  expect(tools.children[0]?.children).toHaveLength(0);
  expect(tools.className).toContain('empty:hidden');
  expect(tools.children[0]?.className).toContain('empty:hidden');
});
