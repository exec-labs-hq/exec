import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { TeachingPort } from '../../voice/runtime/teaching-hold.js';
import { useLessonPlayer } from '../runtime/useLessonPlayer.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  teachBegin: vi.fn(async () => undefined),
  teachStop: vi.fn(async () => undefined),
  teachEnd: vi.fn(async () => undefined),
  teachFade: vi.fn(async () => undefined),
  teachPresent: vi.fn(async () => true),
  onLessonStep: vi.fn(async () => () => undefined),
  onLessonEnd: vi.fn(async () => () => undefined),
  narrateLine: vi.fn(async () => undefined),
  stopSpeaking: vi.fn(async () => undefined),
  releaseVoiceInput: vi.fn(async () => undefined),
  on: vi.fn(async () => () => undefined),
}));
vi.mock('../../../platform/tauri/teach.js', () => native);
vi.mock('../../../platform/tauri/voice.js', () => ({
  narrateLine: native.narrateLine,
  stopSpeaking: native.stopSpeaking,
  releaseVoiceInput: native.releaseVoiceInput,
}));
vi.mock('../../../platform/tauri/events.js', () => ({ on: native.on }));

let port: TeachingPort;
function Probe({ live }: { live: boolean }): null {
  port = useLessonPlayer(live).teaching;
  return null;
}
let root: ReturnType<typeof createRoot>;
beforeEach(() => { vi.clearAllMocks(); root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => { root.unmount(); }); });

const render = async (live: boolean): Promise<void> => {
  await act(async () => { root.render(<StrictMode><Probe live={live} /></StrictMode>); });
};

test('a grant given while the call is live survives the app starting up and re-rendering', async () => {
  await render(true);
  await act(async () => { await port.begin('c1'); });
  await render(true);
  await render(true);
  expect(native.teachBegin).toHaveBeenCalledWith('c1', undefined);
  expect(native.teachStop, 'the agent must not be told the person stopped').not.toHaveBeenCalled();
});

test('stopping a lesson cuts the voice off and never releases the person\'s microphone', async () => {
  await render(true);
  let controls!: ReturnType<typeof useLessonPlayer>;
  function Holder(): null { controls = useLessonPlayer(true); return null; }
  await act(async () => { root.render(<Holder />); });
  await act(async () => { await controls.teaching.begin('c1'); });
  await act(async () => { controls.stop(); });
  expect(native.stopSpeaking).toHaveBeenCalledTimes(1);
  expect(native.releaseVoiceInput).not.toHaveBeenCalled();
});

test('the call ending stops the lesson and tells the agent', async () => {
  await render(true);
  await act(async () => { await port.begin('c1'); });
  await render(false);
  expect(native.teachStop).toHaveBeenCalledWith('c1');
});
