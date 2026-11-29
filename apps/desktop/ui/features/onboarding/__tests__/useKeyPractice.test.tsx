import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { KeyStepId } from '../model/steps.js';
import { DEFAULT_VOICE_KEYS, stepKeys } from '../model/voice-keys.js';
import { useKeyPractice, type KeyPractice } from '../runtime/useKeyPractice.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const HOLD_MS = 350;

let host: HTMLDivElement;
let root: Root;
let latest: KeyPractice;

function Probe({ step }: { step: KeyStepId }): null {
  const keys = stepKeys(step, DEFAULT_VOICE_KEYS);
  latest = useKeyPractice(keys, step === 'hands_free' ? 0 : HOLD_MS);
  return null;
}

async function renderStep(step: KeyStepId): Promise<void> {
  await act(async () => {
    root.render(<Probe step={step} />);
  });
}

function keyDown(code: string, repeat = false): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code, repeat, bubbles: true, cancelable: true }),
    );
  });
}

function keyUp(code: string): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keyup', { code, bubbles: true, cancelable: true }),
    );
  });
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
});

test('single-key hold tracks pressed state, requires holding for HOLD_MS, and ignores key repeat timer resets', async () => {
  await renderStep('dictation');
  expect(latest.pressed.size).toBe(0);
  expect(latest.done).toBe(false);

  keyDown('ControlLeft');
  expect(latest.pressed.has('ControlLeft')).toBe(true);
  expect(latest.done).toBe(false);

  // Releasing before HOLD_MS cancels the timer and keeps done false.
  advance(200);
  keyUp('ControlLeft');
  expect(latest.pressed.has('ControlLeft')).toBe(false);
  expect(latest.done).toBe(false);
  advance(300);
  expect(latest.done).toBe(false);

  // Holding past HOLD_MS latches done, and repeated keydown events do not reset the timer.
  keyDown('ControlLeft');
  advance(200);
  keyDown('ControlLeft', true);
  advance(150);
  expect(latest.done).toBe(true);

  keyUp('ControlLeft');
  expect(latest.pressed.has('ControlLeft')).toBe(false);
  expect(latest.done).toBe(true);
});

test('window blur clears stuck modifier keys and cancels any pending hold timer', async () => {
  await renderStep('voice');
  keyDown('AltLeft');
  expect(latest.pressed.has('AltLeft')).toBe(true);
  expect(latest.done).toBe(false);

  advance(200);
  act(() => {
    window.dispatchEvent(new Event('blur'));
  });
  expect(latest.pressed.has('AltLeft')).toBe(false);
  expect(latest.pressed.size).toBe(0);

  advance(300);
  expect(latest.done).toBe(false);
});

test('changing step resets pressed keys and done latch cleanly', async () => {
  await renderStep('dictation');
  keyDown('ControlLeft');
  advance(HOLD_MS);
  expect(latest.pressed.has('ControlLeft')).toBe(true);
  expect(latest.done).toBe(true);

  await renderStep('voice');
  expect(latest.pressed.size).toBe(0);
  expect(latest.done).toBe(false);
});

test('hands_free two-key chord completes immediately when talk and Command keys are held together and ignores non-target keys', async () => {
  await renderStep('hands_free');

  // Non-modifier keys are completely ignored.
  keyDown('KeyA');
  keyDown('Escape');
  keyDown('ShiftLeft');
  expect(latest.pressed.size).toBe(0);
  expect(latest.done).toBe(false);

  // Unrelated modifier alone does not complete the chord.
  keyDown('ControlLeft');
  advance(HOLD_MS * 2);
  expect(latest.done).toBe(false);
  keyUp('ControlLeft');
  expect(latest.pressed.size).toBe(0);

  // Holding talk key alone does not complete hands_free; pressing Command beside it completes immediately.
  keyDown('AltLeft');
  expect(latest.pressed.has('AltLeft')).toBe(true);
  expect(latest.done).toBe(false);

  keyDown('MetaLeft');
  expect(latest.pressed.has('AltLeft')).toBe(true);
  expect(latest.pressed.has('MetaLeft')).toBe(true);
  expect(latest.done).toBe(true);
});
