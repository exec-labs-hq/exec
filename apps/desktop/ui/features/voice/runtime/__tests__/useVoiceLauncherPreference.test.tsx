import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { useVoiceLauncherPreference } from '../useVoiceLauncherPreference.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const STORAGE_KEY = 'exec.voice.floatingWidget';

interface ConsumerSnapshot {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

let host: HTMLDivElement;
let root: Root;
let first!: ConsumerSnapshot;
let second!: ConsumerSnapshot;

function FirstConsumer(): React.JSX.Element {
  first = useVoiceLauncherPreference();
  return <span data-testid="first">{String(first.enabled)}</span>;
}

function SecondConsumer(): React.JSX.Element {
  second = useVoiceLauncherPreference();
  return <span data-testid="second">{String(second.enabled)}</span>;
}

beforeEach(async () => {
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <>
        <FirstConsumer />
        <SecondConsumer />
      </>,
    );
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  window.localStorage.clear();
});

test('two mounted consumers stay in live sync when setEnabled toggles', async () => {
  expect(first.enabled).toBe(true);
  expect(second.enabled).toBe(true);

  await act(async () => {
    first.setEnabled(false);
  });
  expect(first.enabled).toBe(false);
  expect(second.enabled).toBe(false);
  expect(window.localStorage.getItem(STORAGE_KEY)).toBe('false');
  expect(host.querySelector('[data-testid="second"]')?.textContent).toBe('false');

  await act(async () => {
    second.setEnabled(true);
  });
  expect(first.enabled).toBe(true);
  expect(second.enabled).toBe(true);
  expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');
  expect(host.querySelector('[data-testid="first"]')?.textContent).toBe('true');
});

test('StorageEvent updates mounted consumers for the preference key or storage clear and ignores unrelated keys', async () => {
  window.localStorage.setItem('other.key', 'false');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'other.key', newValue: 'false' }));
  });
  expect(first.enabled).toBe(true);
  expect(second.enabled).toBe(true);

  window.localStorage.setItem(STORAGE_KEY, 'false');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: 'false' }));
  });
  expect(first.enabled).toBe(false);
  expect(second.enabled).toBe(false);

  window.localStorage.clear();
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
  });
  expect(first.enabled).toBe(true);
  expect(second.enabled).toBe(true);
});
