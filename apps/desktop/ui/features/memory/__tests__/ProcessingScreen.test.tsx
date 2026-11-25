import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatProcessing, ChatProcessingState } from '../model/chat-processing.js';
import type { ProcessingChat, ProcessingStatus } from '../model/processing.js';
import type { ProjectSummary } from '../model/types.js';
import { ProcessingScreen } from '../screens/ProcessingScreen.js';

const mocks = vi.hoisted(() => ({
  getProcessingStatus: vi.fn(),
  processTrajectory: vi.fn(),
  skipTrajectory: vi.fn(),
  retryIndexJob: vi.fn(),
}));
vi.mock('../api/client.js', () => mocks);

function row(id: string, state: ChatProcessingState, extra: Partial<ChatProcessing> = {}, project: string | null = 'p1'): ProcessingChat {
  return {
    native_session_id: `native-${id}`, harness_id: 'codex', project_id: project,
    processing: { trajectory_id: id, state, can_process: true, can_skip: false, new_activity: false, ...extra },
  };
}

function status(patch: Partial<ProcessingStatus> = {}): ProcessingStatus {
  return { chats: [], more_chats: 0, recent: [], background: [], ...patch };
}

let host: HTMLDivElement;
let root: Root;
const onNavigate = vi.fn();
const onViewChange = vi.fn();

const open = async (value: ProcessingStatus, projectId: string | null = 'p1', projects: ProjectSummary[] = []) => {
  mocks.getProcessingStatus.mockResolvedValue(value);
  await act(async () => {
    root.render(<ProcessingScreen projects={projects} projectId={projectId} onViewChange={onViewChange} onNavigate={onNavigate} />);
  });
};
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((candidate) => candidate.getAttribute('aria-label') === label);
const click = (label: string) => act(async () => button(label)?.click());

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of Object.values(mocks)) mock.mockReset();
  onNavigate.mockReset();
  onViewChange.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('ProcessingScreen', () => {
  it('lists what needs the person first, then what is in progress, then Exec work and results', async () => {
    await open(status({
      chats: [row('a', 'needs_you', { reason: 'sign_in', can_skip: true }), row('b', 'couldnt_finish', { reason: 'bad_output', can_skip: true }),
        row('c', 'processing', { stage: 'writing', can_process: false, can_skip: true }), row('d', 'waiting', { can_process: false, can_skip: true })],
      background: [{ id: 'import', kind: 'source', title: 'Codex', harness_id: 'codex', state: 'failed', blocked_reason: 'unsupported_schema' }],
      recent: [row('e', 'done', { result: { finished_at: 1, suggested: 2, already_known: false, blocked_by_archive: false } })],
      writer: { harness_id: 'codex', model: 'gpt' }, lessons_today: { used: 3, limit: 10 },
    }));
    expect(Array.from(host.querySelectorAll('h2')).map((heading) => heading.textContent))
      .toEqual(['Needs you', 'In progress', 'Exec', 'Recently finished']);
    const text = host.textContent ?? '';
    expect(text).toContain("This agent's chat history format isn't supported yet.");
    expect(text).toContain('2 suggestions waiting for review.');
    expect(text).toContain('Memory agent: Codex · 3 of 10 daily runs');
    expect(host.querySelectorAll('.astryx-token')).toHaveLength(5);
  });

  it('names each chat by its session and opens it, remembering to come back here', async () => {
    await open(status({ chats: [row('a', 'waiting', { can_process: false, can_skip: true })] }));
    await click('Open session native-a');
    expect(onNavigate).toHaveBeenCalledWith('memory:trajectory:a?from=processing');
  });

  it('says everything is caught up when there is nothing to show', async () => {
    await open(status());
    expect(host.textContent).toContain("You're all caught up.");
    await act(async () => root.unmount());
    root = createRoot(host);
    await open(status({ recent: [row('e', 'done')] }));
    expect(host.textContent).not.toContain("You're all caught up.");
    expect(host.textContent).toContain('Recently finished');
  });

  it('counts the chats beyond the list instead of hiding them silently', async () => {
    await open(status({ chats: [row('a', 'waiting', { can_process: false })], more_chats: 3 }));
    expect(host.textContent).toContain('3 more chats will appear as this list clears.');
  });

  it('shows the project of each chat as a token only when the list spans projects', async () => {
    const projects = [{ project_id: 'p1', display_name: 'vox', memory_count: 0, candidate_count: 0, trajectory_count: 1, processing_count: 0 }];
    const value = status({ chats: [row('a', 'waiting', { can_process: false })] });
    const labels = () => Array.from(host.querySelectorAll('.astryx-token')).map((token) => token.textContent);
    await open(value, 'p1', projects);
    expect(labels()).toEqual(['Waiting']);
    await open(value, null, projects);
    expect(labels()).toEqual(['vox', 'Waiting']);
    expect(host.textContent).not.toMatch(/Unnamed project|ID [0-9a-f]{4}/);
  });

  it('puts Done on the right, just before Process again, with nothing else to read', async () => {
    await open(status({ recent: [row('e', 'done', { result: { finished_at: 1, suggested: 0, already_known: false, blocked_by_archive: false } })] }));
    const actions = button('Process again: Session native-e')!.parentElement!;
    expect(Array.from(actions.children).map((child) => child.textContent)).toEqual(['Done', 'Process again']);
    expect(host.textContent).not.toContain('Processed');
    expect(host.textContent).not.toContain('Nothing new');
  });

  it('shows the whole session name and lets the screen truncate it at the end', async () => {
    const long = 'rollout-2026-10-18T17-38-53-01a14ed1-3ba7-7c40-a86c-70ed79af3ae4_01a14eea-31bb-72c2-b5bd-8503e14c76d5';
    const chat = row('a', 'done');
    await open(status({ recent: [{ ...chat, native_session_id: long }] }));
    const name = button(`Open session ${long}`)!;
    expect(name.textContent).toBe(`Session ${long}`);
    expect(name.className).toContain('truncate');
    expect(name.className).toContain('text-foreground');
    expect(name.className).not.toContain('text-primary');
    expect(name.textContent).not.toContain('...');
  });

  it('says it is checking, and offers a retry when the first load fails', async () => {
    mocks.getProcessingStatus.mockRejectedValueOnce(new Error('down')).mockResolvedValue(status());
    await act(async () => {
      root.render(<ProcessingScreen projects={[]} projectId="p1" onViewChange={onViewChange} onNavigate={onNavigate} />);
    });
    expect(document.body.textContent).toContain("Couldn't load processing");
    expect(host.textContent).toContain('Processing status unavailable.');
    await act(async () => Array.from(document.body.querySelectorAll('button')).find((candidate) => candidate.textContent === 'Try again')?.click());
    expect(host.textContent).toContain("You're all caught up.");
  });

  it('retries, skips and processes from its rows, then shows the new status', async () => {
    mocks.skipTrajectory.mockResolvedValue({});
    mocks.processTrajectory.mockResolvedValue({});
    await open(status({ chats: [row('a', 'couldnt_finish', { reason: 'bad_output', can_skip: true })] }));
    mocks.getProcessingStatus.mockResolvedValue(status({ chats: [row('a', 'waiting', { can_process: false, can_skip: true })] }));
    await click('Try again: Session native-a');
    expect(mocks.processTrajectory).toHaveBeenCalledWith('a');
    expect(host.textContent).toContain('Waiting');
    await click('Skip: Session native-a');
    expect(mocks.skipTrajectory).toHaveBeenCalledWith('a');
  });

  it('retries a failed search update', async () => {
    mocks.retryIndexJob.mockResolvedValue(undefined);
    await open(status({ background: [{ id: 'index', kind: 'index', title: 'Memory index', state: 'failed' }] }));
    await click('Try again: Updating memory search');
    expect(mocks.retryIndexJob).toHaveBeenCalledWith('index');
  });

  it('explains a failed action without leaking its detail and keeps the row', async () => {
    mocks.processTrajectory.mockRejectedValue(new Error('private detail'));
    await open(status({ chats: [row('a', 'couldnt_finish', { reason: 'bad_output' })] }));
    await click('Try again: Session native-a');
    expect(document.body.textContent).toContain("Couldn't start processing. Please try again.");
    expect(document.body.textContent).not.toContain('private detail');
    expect(button('Try again: Session native-a')).toBeDefined();
  });

  it('opens the settings page that fixes a blocked chat', async () => {
    await open(status({ chats: [row('a', 'needs_you', { reason: 'writer_no_credits', can_skip: true })] }));
    await click('Open settings: Session native-a');
    expect(onNavigate).toHaveBeenCalledWith('settings:agents');
  });

  it('switches back to the suggestions', async () => {
    await open(status());
    const suggested = Array.from(host.querySelectorAll<HTMLElement>('[role="radio"]')).find((radio) => radio.textContent === 'Suggested');
    await act(async () => suggested?.click());
    expect(onViewChange).toHaveBeenCalledWith('suggested');
  });
});
