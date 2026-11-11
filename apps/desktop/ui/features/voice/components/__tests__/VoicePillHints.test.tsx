import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const popovers = ['showPopover', 'hidePopover'] as const;
const original = popovers.map((key) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
beforeEach(() => {
  vi.useFakeTimers();
  // Use the library's explicit visibility fallback; this DOM has no visual top layer.
  for (const key of popovers) Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value: undefined });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  popovers.forEach((key, index) => {
    if (original[index]) Object.defineProperty(HTMLElement.prototype, key, original[index]!);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  });
});

async function show(floating: boolean): Promise<void> {
  await act(async () => root.render(
    <VoiceCallPill state="listening" muted={false} destinationLabel="Tasks" movesWindow={floating}
      agent={{ harnessId: 'pi', harnessName: 'Pi', modelName: 'Sonnet' }}
      picker={{ open: false, onToggle: () => undefined }}
      agentPicker={{ open: false, onToggle: () => undefined }}
      modelPicker={{ open: false, onToggle: () => undefined, modelName: 'Sonnet', efforts: [], effort: null, effortLabel: null }}
      onOpenConsole={() => undefined} onMuteChange={() => undefined} onEnd={() => undefined} />,
  ));
}

async function hover(button: HTMLElement): Promise<void> {
  await act(async () => {
    button.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(250);
  });
}
const visibleHints = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')]
  .filter((hint) => hint.style.display === 'block');

test('floating controls never paint a tooltip over the pill in its 64-point window', async () => {
  await show(true);
  for (const button of host.querySelectorAll('button')) {
    await hover(button);
    expect(visibleHints(), button.getAttribute('aria-label') ?? '').toEqual([]);
    expect(button.getAttribute('aria-label')).toBeTruthy();
    await act(async () => {
      button.dispatchEvent(new MouseEvent('mouseleave'));
      await vi.advanceTimersByTimeAsync(150);
    });
  }
});

test('inline controls retain their hover hints where the window has room', async () => {
  await show(false);
  await hover(host.querySelector<HTMLElement>('[data-testid="model-picker"]')!);
  expect(visibleHints().map((hint) => hint.textContent)).toEqual(['Sonnet. Change model and effort.']);
});
