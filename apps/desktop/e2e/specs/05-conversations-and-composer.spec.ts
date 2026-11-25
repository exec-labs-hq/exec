import { expect, test } from '../fixtures/test.js';
import { emitHarnessEvent } from './helpers/workspace-harness-events.js';
import { openSeededChat } from './helpers/workspace-open.js';
import { toasts } from '../fixtures/toasts.js';

const TURN = 'turn-stream-1';
const ANSWER = 'The circular buffer is bounded to 64 KiB.';

test.describe('Conversations, Composer, Streaming Events, Approvals, Questions & Forking', () => {
  test('renders persisted turns and shows the host-streamed answer for a submitted prompt', async ({ page, tauriHost }) => {
    await openSeededChat(page);

    const input = page.getByRole('textbox', { name: 'Task for coding agent' });
    await input.fill('Verify the ring buffer memory bounds.');
    await input.press('Enter');

    await expect.poll(() => tauriHost.getInvocations('harness_session_send').length).toBe(1);
    expect(tauriHost.getInvocations('harness_session_send')[0]?.args).toMatchObject({ conversation_id: 'conv-main' });
    await expect(page.getByText('Verify the ring buffer memory bounds.', { exact: true })).toBeVisible();
    await expect(page.getByText('Processed: Verify the ring buffer memory bounds.', { exact: true })).toBeVisible();
    await expect(page.getByText('I verified the session epoch transitions and Studio host sync.')).toBeVisible();
  });

  test('shows reasoning and answer deltas in the DOM before the turn completes', async ({ page, tauriHost }) => {
    await openSeededChat(page);
    const emit = (event: Record<string, unknown>) => emitHarnessEvent(tauriHost, event, { turnId: TURN });

    await emit({ kind: 'turn', nativeTurnId: 'nt-10', status: 'started' });
    await emit({ kind: 'reasoning_delta', itemId: 'reason-item-1', text: 'Checking lock-free invariants...' });
    await emit({ kind: 'message_delta', itemId: 'msg-item-1', text: 'The circular buffer ' });
    await expect(page.getByText('Checking lock-free invariants...')).toBeVisible();
    await expect(page.getByText('The circular buffer', { exact: false })).toBeVisible();
    await expect(page.getByText(ANSWER)).toHaveCount(0);

    await emit({ kind: 'message_delta', itemId: 'msg-item-1', text: 'is bounded to 64 KiB.' });
    await expect(page.getByText(ANSWER)).toBeVisible();

    await emit({ kind: 'message_completed', itemId: 'msg-item-1', text: ANSWER });
    await emit({ kind: 'turn', nativeTurnId: 'nt-10', status: 'completed' });
    await expect(page.getByText(ANSWER)).toHaveCount(1);
  });

  for (const [label, id, allow] of [['Allow once', 'allow_once', true], ['Deny', 'deny', false]] as const) {
    test(`submits the "${label}" approval with its exact decision payload`, async ({ page, tauriHost }) => {
      await openSeededChat(page);
      await emitHarnessEvent(tauriHost, {
        kind: 'approval_request', nativeRequestId: 'req-approve-1', title: 'Run database migration script',
        summary: 'cargo run --bin migrate -- up',
        options: [{ id: 'allow_once', label: 'Allow once', allows: true }, { id: 'deny', label: 'Deny', allows: false }],
      }, { turnId: 'conv-main-turn-1' });

      await expect(page.getByRole('heading', { name: 'Run database migration script' })).toBeVisible();
      await page.getByRole('radio', { name: label }).click();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();

      await expect.poll(() => tauriHost.getInvocations('harness_session_respond').length).toBe(1);
      expect(tauriHost.getInvocations('harness_session_respond')[0]?.args).toEqual({
        conversation_id: 'conv-main', native_request_id: 'req-approve-1', response: { decision: id, allow },
      });
      await expect(page.getByRole('heading', { name: 'Run database migration script' })).toHaveCount(0);
    });
  }

  test('answers a question with a suggested choice and with a custom free-form answer', async ({ page, tauriHost }) => {
    await openSeededChat(page);
    const ask = (id: string, prompt: string) => emitHarnessEvent(tauriHost, {
      kind: 'question', nativeRequestId: id, prompt, choices: ['Staging', 'Production'],
    }, { turnId: 'conv-main-turn-1' });
    const responses = () => tauriHost.getInvocations('harness_session_respond').map((call) => call.args);

    await ask('req-question-1', 'Which target environment should we deploy to?');
    await page.getByRole('radio', { name: 'Staging' }).click();
    await page.getByRole('button', { name: 'Send answer' }).click();
    await expect.poll(responses).toHaveLength(1);
    expect(responses()[0]).toEqual({ conversation_id: 'conv-main', native_request_id: 'req-question-1', response: { answer: 'Staging' } });

    await ask('req-question-2', 'Which region should we use?');
    const question = page.getByRole('region', { name: 'Question from coding agent' });
    await expect(question.getByRole('heading', { name: 'Which region should we use?' })).toBeVisible();
    await question.getByRole('radio', { name: 'Production' }).click();
    await question.getByRole('textbox', { name: 'Your answer' }).fill('eu-west-2 canary');
    await expect(question.getByRole('radio', { name: 'Production' })).toHaveAttribute('aria-checked', 'false');
    await question.getByRole('button', { name: 'Send answer' }).click();
    await expect.poll(responses).toHaveLength(2);
    expect(responses()[1]).toEqual({ conversation_id: 'conv-main', native_request_id: 'req-question-2', response: { answer: 'eu-west-2 canary' } });
  });

  test('continues with a managed agent and attaches the source session as composer context', async ({ page, tauriHost }) => {
    await openSeededChat(page);

    await page.getByRole('button', { name: 'Continue with agent' }).first().click();
    const menu = page.getByRole('menu', { name: 'Continue with agent' });
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Codex', exact: true }).click();

    await expect.poll(() => tauriHost.getInvocations('agent_session_get_source_path').length).toBe(1);
    expect(tauriHost.getInvocations('agent_session_get_source_path')[0]?.args).toEqual({
      repository_id: 'repo-1', session_id: 'conv-main', thread_id: 'wt-main',
    });
    await expect(page.getByText('Session: Refactor database connection pool')).toBeVisible();
    await expect(menu).toHaveCount(0);
  });

  test('sends the forked chat so a new conversation starts with the source session as context', async ({ page, tauriHost }) => {
    await openSeededChat(page);
    await page.getByRole('button', { name: 'Continue with agent' }).first().click();
    await page.getByRole('menu', { name: 'Continue with agent' }).getByRole('menuitem', { name: 'Codex', exact: true }).click();
    await expect(page.getByText('Session: Refactor database connection pool')).toBeVisible();

    const input = page.getByRole('textbox', { name: 'Task for coding agent' });
    await input.fill('Pick up where that session stopped.');
    await input.press('Enter');

    await expect.poll(() => tauriHost.getInvocations('harness_session_create').length).toBe(1);
    expect(tauriHost.getInvocations('harness_session_create')[0]?.args).toMatchObject({ thread_id: 'wt-main', harness_id: 'codex' });
    await expect.poll(() => tauriHost.getInvocations('harness_session_send').length).toBe(1);
    const sent = tauriHost.getInvocations('harness_session_send')[0]!.args;
    expect(sent.conversation_id).not.toBe('conv-main');
    expect(sent.display_text).toBe('Continue work from prior session conv-main.\n\n---\n\nPick up where that session stopped.');
    expect(sent.conversation_id).toBe('conv-1');
    await expect(page.getByText('Processed: Continue work from prior session conv-main.')).toBeVisible();
    await expect(page.getByRole('tab', { name: /conv-1|Continue work from prior session/, selected: true })).toBeVisible();
  });

  test('renders events across a sequence gap and ignores a duplicated event', async ({ page, tauriHost }) => {
    await openSeededChat(page);
    const done = (itemId: string, text: string, sequence: number) => tauriHost.emit('harness:event', {
      eventId: `ev-${itemId}`, sessionId: 'conv-main', bindingGeneration: 1, execTurnId: 'conv-main-turn-1',
      sequence, at: Date.now(), event: { kind: 'message_completed', itemId, text },
    });

    await done('gap-a', 'Answer before the gap.', 3);
    await expect(page.getByText('Answer before the gap.')).toBeVisible();
    await done('gap-b', 'Answer after the gap.', 7);
    await expect(page.getByText('Answer after the gap.')).toBeVisible();
    await done('gap-b', 'Answer after the gap.', 7);
    await done('gap-c', 'Answer after the duplicate.', 8);
    await expect(page.getByText('Answer after the duplicate.')).toBeVisible();
    await expect(page.getByText('Answer after the gap.')).toHaveCount(1);
    await expect(page.getByText('Answer before the gap.')).toHaveCount(1);
    const order = await page.getByText(/^Answer (before|after) the/).allInnerTexts();
    expect(order).toEqual(['Answer before the gap.', 'Answer after the gap.', 'Answer after the duplicate.']);
  });

  test('resynchronises a conversation that missed events while disconnected', async ({ page, tauriHost }) => {
    await openSeededChat(page);
    const before = tauriHost.getInvocations('harness_conversation_snapshot').length;
    // The host ledger advances without any harness:event reaching the page.
    (tauriHost as unknown as { recordHarnessEventInLedger: (payload: object) => void }).recordHarnessEventInLedger({
      eventId: 'ev-missed', sessionId: 'conv-main', execTurnId: 'conv-main-turn-1', sequence: 40,
      event: { kind: 'message_completed', itemId: 'missed-1', text: 'Written while the page was away.' },
    });
    await expect(page.getByText('Written while the page was away.')).toHaveCount(0);

    await tauriHost.emit('harness:resynchronise', 'conv-main');
    await expect(page.getByText('Written while the page was away.')).toBeVisible();
    const after = tauriHost.getInvocations('harness_conversation_snapshot').slice(before);
    expect(after.some((call) => call.args.after_sequence === 2)).toBe(true);
  });

  test('offers Reconnect and continue after a turn persistence failure and resumes the session', async ({ page, tauriHost }) => {
    await openSeededChat(page);
    await tauriHost.emit('harness:persistence-failure', {
      conversationId: 'conv-main', execTurnId: 'conv-main-turn-1', category: 'write_failed', scope: 'turn',
    });
    await expect(toasts(page).getByText('This turn did not finish.')).toBeVisible();

    await toasts(page).getByRole('button', { name: 'Reconnect and continue' }).click();
    await expect.poll(() => tauriHost.getInvocations('harness_session_resume').map((call) => call.args.conversation_id)).toContain('conv-main');
    await expect(toasts(page).getByText('This turn did not finish.')).toHaveCount(0);
  });
});
