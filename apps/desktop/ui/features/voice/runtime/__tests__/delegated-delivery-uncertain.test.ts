import { expect, test, vi } from 'vitest';
import { runDelegatedTurn } from '../delegated-turn.js';

const stop = vi.hoisted(() => vi.fn());
vi.mock('../../../conversations/agent-turn-public.js', () => ({ listenForAgentTurn: async () => ({
  outputText: () => '', markSubmitted: vi.fn(), stopListening: stop,
}) }));

test('uncertain saved delivery is reported honestly without claiming a failed send or replaying', async () => {
  const report = vi.fn(); const submit = vi.fn(async () => {
    throw { code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true };
  });
  await runDelegatedTurn({ sessionId: 'bot', submit, report });
  expect(submit).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith('done', "Your message is saved, but I couldn't confirm delivery. Check the bot before sending it again.");
  expect(stop).toHaveBeenCalledOnce();
});
