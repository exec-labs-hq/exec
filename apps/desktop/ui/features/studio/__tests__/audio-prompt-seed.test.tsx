import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { CanvasAudioPromptPanel } from '../composer/components/CanvasAudioPromptPanel.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let host: HTMLDivElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('starts the prompt box with the seeded text and sends it as is', async () => {
  const onSubmit = vi.fn(async () => true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<CanvasAudioPromptPanel kind="music" initialText="Driving electronic, 120 BPM" onSubmit={onSubmit} />));
  const box = host.querySelector('textarea')!;
  expect(box.value).toBe('Driving electronic, 120 BPM');
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
  expect(onSubmit).toHaveBeenCalledWith('Driving electronic, 120 BPM');
});

it('stays empty without a seed', async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<CanvasAudioPromptPanel kind="voice" onSubmit={async () => true} />));
  expect(host.querySelector('textarea')!.value).toBe('');
});
