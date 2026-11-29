import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ThemeProvider, useThemeMode } from '../../AppTheme.js';
import { readStoredTheme, storeTheme, THEMES } from '../themes.js';

const memory = (entries: Record<string, string> = {}) => {
  const map = new Map(Object.entries(entries));
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
};

test('a stored theme wins, and a choice made before themes existed carries over', () => {
  expect(readStoredTheme(memory({ 'exec.theme': 'paper' }), 'dark')).toBe('paper');
  expect(readStoredTheme(memory({ 'exec.appearance': 'light' }), 'dark')).toBe('light');
  expect(readStoredTheme(memory({ 'exec.appearance': 'dark' }), 'light')).toBe('graphite');
  expect(readStoredTheme(memory(), 'dark')).toBe('graphite');
  expect(readStoredTheme(memory({ 'exec.theme': 'gone' }), 'light')).toBe('light');
});

test('storing a theme keeps the plain light or dark preference in step', () => {
  const store = memory();
  storeTheme(store, 'paper');
  expect(store.map.get('exec.appearance')).toBe('light');
  storeTheme(store, 'slate');
  expect(store.map.get('exec.appearance')).toBe('dark');
});

test('there are light themes as well as dark ones', () => {
  expect(THEMES.filter((theme) => theme.mode === 'light').map((theme) => theme.id)).toEqual(['light', 'paper']);
});

let host: HTMLDivElement;
let root: Root;
let controls: ReturnType<typeof useThemeMode>;
function Probe(): null { controls = useThemeMode(); return null; }
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const html = document.documentElement;

test('a light theme puts the whole window in light mode with its own palette', async () => {
  await act(async () => root.render(<ThemeProvider withLayers={false}><Probe /></ThemeProvider>));
  expect(html.dataset.palette).toBe('graphite');
  expect(html.getAttribute('data-theme')).not.toBe('light');
  await act(async () => controls.setTheme('paper'));
  expect(html.dataset.palette).toBe('paper');
  expect(html.getAttribute('data-theme')).toBe('light');
  expect(controls.mode).toBe('light');
});

test('the light and dark switch keeps a chosen theme of that mode and otherwise opens the default', async () => {
  await act(async () => root.render(<ThemeProvider withLayers={false}><Probe /></ThemeProvider>));
  await act(async () => controls.setTheme('slate'));
  await act(async () => controls.setMode('dark'));
  expect(controls.theme).toBe('slate');
  await act(async () => controls.setMode('light'));
  expect(controls.theme).toBe('light');
  await act(async () => controls.toggle());
  expect(controls.theme).toBe('graphite');
  expect(localStorage.getItem('exec.appearance')).toBe('dark');
});

test('a theme chosen in another Exec window is followed', async () => {
  await act(async () => root.render(<ThemeProvider withLayers={false}><Probe /></ThemeProvider>));
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'exec.theme', newValue: 'warm-stone' })); });
  expect(controls.theme).toBe('warm-stone');
});
