import { expect, test } from 'vitest';
import { STILL_STARTING, steerOutput } from '../voice-steer.js';

// Wrong outcome: the voice tells the person the work has changed when the agent only has the idea queued.
test('a delivered idea is passed along and never reported as already applied', () => {
  const output = steerOutput({ delivered: true }, 'run the tests');
  expect(output).toMatchObject({ ok: true, passedTo: 'run the tests' });
  expect(String(output.note)).toMatch(/do not say anything has changed yet/);
});

// Wrong outcome: a refusal sounds like the work was stopped, or the idea is claimed sent.
test('each refusal says nothing was sent and what the person can do next', () => {
  const unsupported = steerOutput({ delivered: false, reason: 'unsupported' }, 'x');
  expect(unsupported).toMatchObject({ ok: false });
  expect(String(unsupported.error)).toMatch(/nothing was sent and the work carries on/);
  const finished = steerOutput({ delivered: false, reason: 'no_active_turn' }, 'x');
  expect(String(finished.error)).toMatch(/finished just now, so the idea was not sent/);
  expect(steerOutput({ delivered: false }, 'x')).toEqual(finished);
  expect(STILL_STARTING).toMatch(/still starting, so nothing was sent yet/);
});
