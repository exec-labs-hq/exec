import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatProcessing, ChatProcessingState } from '../model/chat-processing.js';
import { TrajectoryDetailScreen } from '../screens/TrajectoryDetailScreen.js';

const mocks = vi.hoisted(() => ({
  getTrajectory: vi.fn(),
  getChatProcessing: vi.fn(),
  processTrajectory: vi.fn(),
  skipTrajectory: vi.fn(),
}));
vi.mock('../api/client.js', () => mocks);

const trajectory = {
  id: 't1', harness_id: 'codex', native_session_id: 's1', project_id: 'p1', started_at: 1_710_000_000,
  outcome: 'success', coverage: 'complete', title: 'Fix install', visible_event_count: 1,
};

const found = { finished_at: 5, suggested: 1, already_known: false, blocked_by_archive: false };

function chat(state: ChatProcessingState, extra: Partial<ChatProcessing> = {}): ChatProcessing {
  return { trajectory_id: 't1', state, can_process: true, can_skip: false, new_activity: false, ...extra };
}

let host: HTMLDivElement;
let root: Root;
const onNavigate = vi.fn();

const serve = (processing: ChatProcessing | null, extra: Record<string, unknown> = {}) =>
  mocks.getTrajectory.mockResolvedValue({ trajectory: { ...trajectory, processing, ...extra }, events: [] });
const open = () => act(async () => {
  root.render(<TrajectoryDetailScreen trajectoryId="t1" onBack={vi.fn()} onNavigate={onNavigate} />);
});
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((candidate) => candidate.getAttribute('aria-label') === label);
const click = (label: string) => act(async () => button(label)?.click());
const token = () => host.querySelector('.astryx-token')?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of Object.values(mocks)) mock.mockReset();
  onNavigate.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('TrajectoryDetailScreen processing', () => {
  it('shows Waiting on the same page the moment Process is clicked', async () => {
    serve(chat('skipped'));
    mocks.processTrajectory.mockResolvedValue(chat('waiting', { can_process: false, can_skip: true }));
    await open();
    expect(token()).toBe('Skipped');

    await click('Process: Session s1');

    expect(mocks.processTrajectory).toHaveBeenCalledExactlyOnceWith('t1');
    expect(token()).toBe('Waiting');
    expect(host.textContent).toContain('Starts automatically.');
    expect(button('Process: Session s1')).toBeUndefined();
    expect(button('Skip: Session s1')).toBeDefined();
  });

  it('lets a chat that waits for the schedule be started early, and says it starts by itself', async () => {
    serve(chat('waiting', { can_skip: true }));
    await open();
    expect(token()).toBe('Waiting');
    expect(host.textContent).toContain('Starts automatically.');
    expect(button('Process now: Session s1')).toBeDefined();
    expect(host.textContent).not.toContain('Not processed');
  });

  it('shows Done with nothing else to read when the chat left nothing to review', async () => {
    serve(chat('done', { result: { finished_at: 5, suggested: 0, already_known: false, blocked_by_archive: false } }));
    await open();
    expect(token()).toBe('Done');
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.textContent).not.toContain('Processed');
    expect(button('Process again: Session s1')).toBeDefined();
  });

  it('follows the chat to Done, then reloads the session so its judgement appears', async () => {
    serve(chat('waiting', { can_process: false, can_skip: true }));
    mocks.getChatProcessing
      .mockResolvedValueOnce([chat('processing', { stage: 'writing', progress: { done: 1, total: 3 }, can_process: false })])
      .mockResolvedValueOnce([chat('done', { result: found })]);
    await open();
    await advance(2_000);
    expect(token()).toBe('Processing');
    expect(host.textContent).toContain('Writing a suggestion.');
    expect(host.textContent).toContain('1 of 3');

    serve(chat('done', { result: found }), { judged_at: 5, judgement: { reusable: 0.9, evidence: 0.8, outcome: { name: 'success' } } });
    await advance(2_000);
    expect(token()).toBe('Done');
    expect(host.textContent).toContain('1 suggestion waiting for review.');
    expect(mocks.getTrajectory).toHaveBeenLastCalledWith('t1', { limit: 1 });
    expect(host.textContent).toContain('Judged');
    await advance(30_000);
    expect(mocks.getChatProcessing).toHaveBeenCalledTimes(2);
  });

  it('shows the same state again after leaving and coming back', async () => {
    serve(chat('processing', { stage: 'comparing' }));
    mocks.getChatProcessing.mockResolvedValue([chat('processing', { stage: 'comparing' })]);
    await open();
    await act(async () => root.unmount());
    root = createRoot(host);
    await open();
    expect(token()).toBe('Processing');
    expect(host.textContent).toContain('Comparing with your memories.');
  });

  it('says plainly when starting fails and lets the person try again', async () => {
    serve(chat('skipped'));
    mocks.processTrajectory.mockRejectedValue(new Error('private detail'));
    await open();
    await click('Process: Session s1');
    expect(document.body.textContent).toContain("Couldn't start processing. Please try again.");
    expect(document.body.textContent).not.toContain('private detail');
    expect(token()).toBe('Skipped');
    expect((button('Process: Session s1') as HTMLButtonElement).disabled).toBe(false);
  });

  it('sends a blocked chat to the settings page that fixes it', async () => {
    serve(chat('needs_you', { reason: 'writer_signed_out', can_skip: true }));
    await open();
    expect(host.textContent).toContain('Sign in to your memory agent to continue.');
    await click('Open settings: Session s1');
    expect(onNavigate).toHaveBeenCalledWith('settings:agents');
  });

  it('skips a chat that could not finish and shows it skipped', async () => {
    serve(chat('couldnt_finish', { reason: 'bad_output', can_skip: true }));
    mocks.skipTrajectory.mockResolvedValue(chat('skipped'));
    await open();
    await click('Skip: Session s1');
    expect(mocks.skipTrajectory).toHaveBeenCalledWith('t1');
    expect(token()).toBe('Skipped');
    expect(button('Skip: Session s1')).toBeUndefined();
    expect(button('Process: Session s1')).toBeDefined();
  });

  it('never offers to retry a chat whose earlier result is unconfirmed', async () => {
    serve(chat('couldnt_finish', { reason: 'idempotency_outcome_unknown', can_process: false, can_skip: true }));
    await open();
    expect(host.textContent).toContain('may have used credits');
    expect(button('Try again: Session s1')).toBeUndefined();
    expect(button('Skip: Session s1')).toBeDefined();
  });

  it('shows the judgement of a finished chat without any processing controls in the way', async () => {
    serve(chat('done'), { judged_at: 1_710_000_000, judgement: { gate_reason: { kind: 'task_not_succeeded' }, reusable: 0.1, evidence: 0.8 } });
    await open();
    expect(host.textContent).toContain('Judged');
    expect(host.textContent).toContain("The task didn't finish.");
    expect(host.textContent).not.toContain('Save as memory');
  });

  it('names the chat project even when All projects is selected', async () => {
    serve(chat('done'));
    const projects = [{ project_id: 'p1', display_name: 'vox', memory_count: 0, candidate_count: 0, trajectory_count: 1, processing_count: 0 }];
    await act(async () => {
      root.render(<TrajectoryDetailScreen trajectoryId="t1" projectName={null} projects={projects} onBack={vi.fn()} onNavigate={onNavigate} />);
    });
    expect(host.textContent).toContain('vox · ');
  });
});
