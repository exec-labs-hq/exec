import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TrajectoryRow } from '../components/TrajectoryRow.js';
import type { ChatProcessing, ChatProcessingState } from '../model/chat-processing.js';
import type { TrajectoryRecord } from '../model/types.js';
import { TrajectoryListScreen } from '../screens/TrajectoryListScreen.js';

const mocks = vi.hoisted(() => ({ listTrajectories: vi.fn() }));
vi.mock('../api/client.js', () => ({ listTrajectories: mocks.listTrajectories }));

let host: HTMLDivElement;
let root: Root;

const rollout = 'rollout-2026-09-27T15-43-50-01a0e25b-522b-7173-8858-39f83d58a1e3';
const base: TrajectoryRecord = {
  id: 't1', harness_id: 'codex', native_session_id: rollout, project_id: 'p1',
  started_at: Date.now() - 10_000, ended_at: Date.now(), outcome: 'completed', coverage: 'complete',
  title: `codex session ${rollout}`, summary: 'Fix the usage button alignment', visible_event_count: 17,
};

const chat = (state: ChatProcessingState, extra: Partial<ChatProcessing> = {}): ChatProcessing =>
  ({ trajectory_id: 't1', state, can_process: true, can_skip: false, new_activity: false, ...extra });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.listTrajectories.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('shows the person request instead of a raw rollout ID and keeps the ID as secondary detail', async () => {
  await act(async () => root.render(<TrajectoryRow trajectory={base} processing={chat('waiting')} onClick={vi.fn()} onProcess={vi.fn()} />));

  expect(host.querySelector('h3')?.textContent).toBe('Fix the usage button alignment');
  expect(host.textContent).not.toContain(`codex session ${rollout}`);
  expect(host.querySelector('button[title]')?.getAttribute('title')).toContain(rollout);
  expect(host.querySelector('p')?.textContent).toContain('Completed');
  const token = host.querySelector('.astryx-token');
  expect(token?.textContent).toBe('Waiting');
  expect(token?.getAttribute('data-size')).toBe('sm');
  expect(token?.getAttribute('data-color')).toBe('gray');
  expect(host.textContent).not.toContain('Unknown');
  expect(host.querySelectorAll('button')).toHaveLength(1);
});

it('falls back to the agent name when no request exists and stays truthful about unknown outcomes', async () => {
  await act(async () => root.render(<TrajectoryRow
    trajectory={{ ...base, summary: null, outcome: 'unknown' }}
    onClick={vi.fn()}
  />));
  expect(host.querySelector('h3')?.textContent).toBe('Codex session');
  expect(host.querySelector('p')?.textContent).toContain('Ended');
  expect(host.querySelector('.astryx-token')).toBeNull();
});

it.each([
  ['DONE', 'Completed'], ['ok', 'Completed'], ['ERROR', 'Failed'], ['aborted', 'Stopped'], ['RUNNING', 'Running'],
])('maps the %s session outcome to %s in the details line', async (outcome, label) => {
  await act(async () => root.render(<TrajectoryRow trajectory={{ ...base, outcome }} onClick={vi.fn()} />));
  expect(host.querySelector('p')?.textContent).toContain(label);
});

it.each<[ChatProcessingState, string, string]>([
  ['waiting', 'Waiting', 'gray'],
  ['processing', 'Processing', 'yellow'],
  ['needs_you', 'Needs you', 'yellow'],
  ['skipped', 'Skipped', 'gray'],
  ['done', 'Done', 'green'],
])('shows the %s processing state as one %s %s token', async (state, label, color) => {
  await act(async () => root.render(<TrajectoryRow trajectory={base} processing={chat(state)} onClick={vi.fn()} />));
  const tokens = host.querySelectorAll('.astryx-token');
  expect(tokens).toHaveLength(1);
  expect(tokens[0]?.textContent).toBe(label);
  expect(tokens[0]?.getAttribute('data-color')).toBe(color);
  expect(host.querySelector('[tabindex="0"]') !== null).toBe(state !== 'done');
});

it('marks a chat that could not finish in red with a warning icon', async () => {
  await act(async () => root.render(<TrajectoryRow trajectory={base} processing={chat('couldnt_finish')} onClick={vi.fn()} />));
  const token = host.querySelector('.astryx-token');
  expect(token?.textContent).toBe("Couldn't finish");
  expect(token?.getAttribute('data-color')).toBe('red');
  expect(token?.querySelector('svg')).not.toBeNull();
});

it('offers a button only for a chat that stopped for good, and says Try again after a failure', async () => {
  const labels = async (processing: ChatProcessing) => {
    await act(async () => root.render(<TrajectoryRow trajectory={base} processing={processing} onClick={vi.fn()} onProcess={vi.fn()} />));
    return Array.from(host.querySelectorAll('button')).map((button) => button.textContent).filter((text) => text !== base.summary);
  };
  expect(await labels(chat('skipped'))).toEqual(['Process']);
  expect(await labels(chat('couldnt_finish'))).toEqual(['Try again']);
  expect(await labels(chat('waiting'))).toEqual([]);
  expect(await labels(chat('processing'))).toEqual([]);
  expect(await labels(chat('done'))).toEqual([]);
  expect(await labels(chat('couldnt_finish', { can_process: false }))).toEqual([]);
});

it('starts processing from the row without opening the chat', async () => {
  const onClick = vi.fn();
  const onProcess = vi.fn();
  await act(async () => root.render(<TrajectoryRow trajectory={base} processing={chat('skipped')} onClick={onClick} onProcess={onProcess} />));
  await act(async () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Process')?.click());
  expect(onProcess).toHaveBeenCalledOnce();
  expect(onClick).not.toHaveBeenCalled();
});

it('names the project as quiet text only when the list spans projects', async () => {
  await act(async () => root.render(<TrajectoryRow trajectory={base} projectName="vox" onClick={vi.fn()} />));
  const projectPill = host.querySelector('[title="vox"]');
  expect(projectPill?.textContent).toBe('vox');
  expect(projectPill?.className).toContain('rounded-compact-control');
  expect(projectPill?.className).toContain('type-hint');
  expect(host.querySelector('.astryx-token')).toBeNull();
  expect(host.textContent).not.toMatch(/ID [0-9a-f]{8}/);
  await act(async () => root.render(<TrajectoryRow trajectory={base} onClick={vi.fn()} />));
  expect(host.querySelector('[title="vox"]')).toBeNull();
  expect(host.textContent).not.toContain('No project');
});

it('says so when a chat in a cross-project list belongs to no project, instead of leaving a gap', async () => {
  await act(async () => root.render(<TrajectoryRow trajectory={{ ...base, project_id: null }} projectName={null} onClick={vi.fn()} />));
  expect(host.textContent).toContain('No project');
  expect(host.querySelector('[title^="This chat did not run in a project"]')).not.toBeNull();
  expect(Array.from(host.querySelectorAll('.astryx-token')).map((token) => token.textContent)).not.toContain('No project');
});

it('asks the server to search by what the person typed from the displayed title', async () => {
  mocks.listTrajectories
    .mockResolvedValueOnce({ trajectories: [base, { ...base, id: 't2', summary: 'Rename the ledger writer' }], next_cursor: null })
    .mockResolvedValueOnce({ trajectories: [base], next_cursor: null });
  await act(async () => root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={vi.fn()} />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'usage button');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
  expect(mocks.listTrajectories).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'usage button' }));
  expect(host.textContent).toContain('Fix the usage button alignment');
  expect(host.textContent).not.toContain('Rename the ledger writer');
});

it('keeps a very long request on one truncated line and the action label short', async () => {
  const long = `Use only Exec's built-in tools. ${'Open three tabs in parallel. '.repeat(40)}`;
  await act(async () => root.render(<TrajectoryRow trajectory={{ ...base, summary: long }} processing={chat('skipped')} onClick={vi.fn()} onProcess={vi.fn()} />));
  const title = host.querySelector('h3 button')!;
  expect(title.className).toContain('truncate');
  expect(title.getAttribute('title')).toContain('Open three tabs');
  const process = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Process');
  expect(process?.getAttribute('aria-label')).toContain('Process:');
  expect(host.querySelectorAll('button').length).toBe(2);
});
