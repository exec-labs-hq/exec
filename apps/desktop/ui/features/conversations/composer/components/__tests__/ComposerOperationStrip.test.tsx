import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { EMPTY_TURN_ACTIVITY } from '../../../transcript/agent-turn/public.js';
import type { TurnDecision } from '../../../transcript/model/agent-turn.js';
import { ComposerOperationStrip } from '../ComposerOperationStrip.js';
import type { ComposerOperationStatus } from '../../model/operation-status.js';

const mount = async (status: ComposerOperationStatus) => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (next: ComposerOperationStatus) => act(async () => root.render(<ComposerOperationStrip status={next} />));
  await render(status);
  return { host, render, cleanup: async () => { await act(async () => root.unmount()); host.remove(); } };
};
const base: ComposerOperationStatus = {
  documentTitle: 'Essay.md', label: 'Running', detail: null, state: 'working',
  activities: EMPTY_TURN_ACTIVITY, actions: [], decision: null, onRespond: vi.fn(),
};
const log = (...items: [string, string, 'working' | 'succeeded' | 'failed'][]) => ({
  omitted: 0, evicted: [], items: items.map(([id, label, status]) => ({ id, label, status })),
});
const approval: Extract<TurnDecision, { kind: 'approval_request' }> = {
  kind: 'approval_request', nativeRequestId: 'request', title: 'Write Essay.md?', summary: 'Save the generated essay.',
  options: [{ id: 'once', label: 'Allow once', allows: true }, { id: 'no', label: 'Deny', allows: false }],
};
const toggle = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[aria-controls]')!;
const drawer = (host: HTMLElement) => host.querySelector<HTMLElement>('[id]:not([aria-live])')!;
const press = (host: HTMLElement, text: string) => act(async () =>
  [...host.querySelectorAll('button')].find((item) => item.textContent === text)!.click());
const status = (host: HTMLElement) => host.querySelector('[role="status"]')!;

test('while working, the last step is the row: a spinner and its command, with earlier steps in the drawer', async () => {
  const { host, cleanup } = await mount({ ...base, activities: log(
    ['read', "Ran /bin/zsh -lc 'cat Essay.md'", 'succeeded'],
    ['write', "Ran /bin/zsh -lc \"python3 - <<'PY'\nPath('Essay.md').write_text(essay)\nPY\"", 'working']) });
  try {
    expect(status(host).textContent).toBe("python3 - <<'PY'");
    expect(status(host).querySelector('svg, [role="status"]')).not.toBeNull();
    expect(toggle(host).getAttribute('aria-expanded')).toBe('false');
    expect(drawer(host).hasAttribute('inert')).toBe(true);
    expect([...host.querySelectorAll('ul > li')].map((row) => row.querySelector('button')?.textContent)).toEqual(['Rancat Essay.md']);
    await act(async () => toggle(host).click());
    expect(drawer(host).hasAttribute('inert')).toBe(false);
    expect(host.querySelector('.bg-act')).toBeNull();
  } finally { await cleanup(); }
});

test('a tool that is not a shell command keeps its name next to its target', async () => {
  const { host, cleanup } = await mount({ ...base, activities: { omitted: 0, evicted: [], items: [{ id: 'r', label: 'Read', detail: 'src/main.ts', status: 'working' }] } });
  try { expect(status(host).textContent).toBe('Readsrc/main.ts'); } finally { await cleanup(); }
});

test('a single running step has nothing to expand, and a run with no step yet shows its phase', async () => {
  const { host, render, cleanup } = await mount({ ...base, activities: log(['a', 'Ran ls', 'working']) });
  try {
    expect(host.querySelector('button[aria-controls]')).toBeNull();
    await render({ ...base, label: 'Saving document' });
    expect(status(host).textContent).toBe('Saving document');
  } finally { await cleanup(); }
});

test('Escape collapses the drawer and returns focus to its control; an outside press does too', async () => {
  const { host, cleanup } = await mount({ ...base, activities: log(['a', 'Ran ls', 'succeeded'], ['b', 'Ran pwd', 'working']) });
  try {
    await act(async () => toggle(host).click());
    await act(async () => { toggle(host).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(toggle(host).getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle(host));
    await act(async () => toggle(host).click());
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(toggle(host).getAttribute('aria-expanded')).toBe('false');
  } finally { await cleanup(); }
});

test('an approval takes the place of the running line, answers in one tap and survives a failed send', async () => {
  const respond = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  const steps = log(['a', 'Ran ls', 'succeeded'], ['b', 'Ran pwd', 'working']);
  const { host, render, cleanup } = await mount({ ...base, activities: steps, decision: approval, onRespond: respond });
  try {
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelector('button[aria-controls]')).toBeNull();
    expect(host.querySelector('svg.lucide-octagon-alert')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="region"][aria-label="Decision required"] h2')?.textContent).toBe('Write Essay.md?');
    await press(host, 'Allow once');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[data-exec-standalone-toast] [role="alert"]')?.textContent).toContain("Couldn't send your answer");
    await press(host, 'Allow once');
    expect(respond).toHaveBeenLastCalledWith('request', { decision: 'once', allow: true });
    await render({ ...base, activities: steps });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[data-exec-standalone-toast]')).toBeNull();
    expect(status(host).textContent).toBe('pwd');
  } finally { await cleanup(); }
});

test('an open drawer stays shut while a question is pending and is not reopened by it', async () => {
  const steps = log(['a', 'Ran ls', 'succeeded'], ['b', 'Ran pwd', 'working']);
  const { host, render, cleanup } = await mount({ ...base, activities: steps });
  try {
    await act(async () => toggle(host).click());
    await render({ ...base, activities: steps, decision: approval });
    expect(drawer(host).hasAttribute('inert')).toBe(true);
    await render({ ...base, activities: steps });
    expect(toggle(host).getAttribute('aria-expanded')).toBe('true');
  } finally { await cleanup(); }
});

test('a question accepts a suggested answer or typed text', async () => {
  const respond = vi.fn().mockResolvedValue(undefined);
  const { host, cleanup } = await mount({ ...base, onRespond: respond,
    decision: { kind: 'question', nativeRequestId: 'q', prompt: 'Which tone?', choices: ['Formal', 'Casual'] } });
  try {
    await press(host, 'Casual');
    expect(respond).toHaveBeenLastCalledWith('q', { answer: 'Casual' });
    const input = host.querySelector<HTMLInputElement>('input')!;
    const send = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Send')!;
    expect(send.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' Warm ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => send.click());
    expect(respond).toHaveBeenLastCalledWith('q', { answer: 'Warm' });
  } finally { await cleanup(); }
});

test('every step is kept in a list that scrolls after about four rows, and omitted history is stated', async () => {
  const items = Array.from({ length: 12 }, (_, i) => [`s${i}`, `Ran ls dir${i}`, 'succeeded'] as [string, string, 'succeeded']);
  const { host, cleanup } = await mount({ ...base, state: 'completed', label: 'Completed', detail: 'Created “Essay”.',
    activities: { ...log(...items), omitted: 2, evicted: ['x', 'y'] } });
  try {
    const list = host.querySelector<HTMLElement>('ul[aria-label="Tool activity"]')!;
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).toContain('max-h-[7.5rem]');
    expect(list.querySelectorAll(':scope > li')).toHaveLength(13);
    expect(list.textContent).toContain('2 earlier steps are not kept.');
    expect(host.textContent).not.toContain('Show');
  } finally { await cleanup(); }
});

test('a finished document replaces the last step with its result; follow-up actions are icons shown on hover', async () => {
  const open = vi.fn();
  const { host, cleanup } = await mount({ ...base, state: 'completed', label: 'Completed', detail: 'Created “AI agents”.',
    activities: log(['a', 'Ran ls', 'succeeded'], ['w', 'Ran write', 'succeeded']),
    actions: [{ kind: 'open', label: 'Open document', onClick: open }, { kind: 'close', label: 'Close', onClick: vi.fn() }] });
  try {
    expect(status(host).textContent).toBe('CompletedCreated “AI agents”.');
    expect(host.querySelectorAll('ul > li')).toHaveLength(2);
    const actions = host.querySelector<HTMLElement>('button[aria-label="Open document"]')!.parentElement!;
    expect(actions.className).toContain('opacity-0');
    expect(actions.className).toContain('group-hover/row:opacity-100');
    expect(actions.textContent).toBe('');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Open document"]')!.click());
    expect(open).toHaveBeenCalledOnce();
    expect(host.querySelector('button[aria-label="Close"]')).not.toBeNull();
  } finally { await cleanup(); }
});

test('a failure keeps the row neutral, projects a toast, and keeps its actions visible', async () => {
  const retry = vi.fn();
  const { host, cleanup } = await mount({ ...base, state: 'failed', label: 'Codex could not finish',
    detail: 'Sign in to this coding agent in Agent settings, then try again.',
    actions: [{ kind: 'retry', label: 'Try again', onClick: retry }] });
  try {
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('.text-danger')).toBeNull();
    expect(host.querySelector('.bg-danger')).toBeNull();
    expect(status(host).querySelector('span.text-foreground')?.textContent).toBe('Codex could not finish');
    expect(status(host).querySelector('.sr-only')).toBeNull();
    expect(status(host).querySelector('span.text-muted-foreground')?.textContent).toContain('Sign in to this coding agent');
    expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('Codex could not finish');
    expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('Sign in to this coding agent');
    expect(host.querySelector<HTMLElement>('button[aria-label="Try again"]')!.parentElement!.className).toContain('opacity-100');
    expect(host.querySelector('button[aria-label="Try again"]')!.className).not.toContain('hover:text-foreground');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Try again"]')!.click());
    expect(retry).toHaveBeenCalledOnce();
  } finally { await cleanup(); }
});

test('a very large command stays one clipped chip on the row', async () => {
  const huge = `Ran /bin/zsh -lc 'echo ${'x'.repeat(30_000)}'`;
  const { host, cleanup } = await mount({ ...base, activities: log(['a', 'Ran ls', 'succeeded'], ['bad', huge, 'working']) });
  try {
    expect(status(host).textContent!.length).toBeLessThan(200);
    expect(status(host).textContent).toContain('…');
  } finally { await cleanup(); }
});

test('a phase summary keeps the native-derived label as the row and Canvas names its own progress group', async () => {
  const { host, cleanup } = await mount({ ...base, label: 'Designing', summaryMode: 'phase', progressLabel: 'Canvas progress',
    activities: log(['a', "Ran /bin/zsh -lc 'ls'", 'working']) });
  try {
    expect(host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Canvas progress');
    expect(status(host).textContent).toContain('Designing');
    expect(status(host).textContent).not.toContain('ls');
  } finally { await cleanup(); }
  const document = await mount(base);
  try { expect(document.host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Document progress'); }
  finally { await document.cleanup(); }
});

test('the undo action is an icon-only labelled button that calls its handler', async () => {
  const onClick = vi.fn();
  const { host, cleanup } = await mount({ ...base, state: 'completed', label: 'Completed',
    actions: [{ kind: 'undo', label: 'Undo run', onClick }] });
  try {
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="Undo run"]')!;
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.textContent).toBe('');
    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledOnce();
  } finally { await cleanup(); }
});

test('at most three Canvas thumbnails render with the small radius', async () => {
  const thumbnails = ['a', 'b', 'c', 'd'].map((hash) => ({ src: `exec-studio://cp_1/${hash}`, alt: `Image ${hash}` }));
  const { host, cleanup } = await mount({ ...base, state: 'completed', label: 'Completed', thumbnails });
  try {
    const images = [...host.querySelectorAll('img')];
    expect(images.map((image) => image.getAttribute('src'))).toEqual(thumbnails.slice(0, 3).map((item) => item.src));
    expect(images.every((image) => image.className.includes('rounded-sm'))).toBe(true);
    expect(images[0]?.getAttribute('alt')).toBe('Image a');
  } finally { await cleanup(); }
});
