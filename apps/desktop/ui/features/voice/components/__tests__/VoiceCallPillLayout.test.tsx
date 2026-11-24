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

test('the status and destination sit above the four call controls', async () => {
  await show({
    agent, agentPicker: { open: false, onToggle: vi.fn() }, modelPicker: model,
    onOpenConsole: vi.fn(), movesWindow: true, picker: { open: false, onToggle: vi.fn() },
  });
  const status = pill().querySelector('[role=status]');
  const destination = pill().querySelector('[data-testid=destination-picker]');
  const config = pill().querySelector('[data-testid=pill-config]');
  const mute = pill().querySelector('[aria-label="Mute microphone"]');
  const end = pill().querySelector('[aria-label="End call"]');
  const row = [...pill().children].find((child) => child.contains(config));
  const strip = row?.previousElementSibling;

  expect(status).not.toBeNull();
  expect(destination).not.toBeNull();
  expect(mute).not.toBeNull();
  expect(end).not.toBeNull();
  expect(strip?.contains(status)).toBe(true);
  expect(strip?.contains(destination)).toBe(true);
  expect(config?.querySelector('[data-testid=agent-picker]')).not.toBeNull();
  expect(config?.querySelector('[data-testid=model-picker]')).not.toBeNull();
  expect(row?.contains(mute)).toBe(true);
  expect(row?.contains(end)).toBe(true);
});
