import { expect, test } from 'vitest';
import { wakeDescription, wakeOffered } from '../model/wake.js';

test('the row is offered only once the host says this build can listen', () => {
  expect(wakeOffered(null)).toBe(false);
  expect(wakeOffered('unsupported')).toBe(false);
  for (const status of ['off', 'preparing', 'listening', 'unavailable', 'needs_microphone'] as const) expect(wakeOffered(status)).toBe(true);
});

test('the words follow what is really happening once it is turned on', () => {
  expect(wakeDescription(true, true, 'preparing')).toMatch(/downloading/);
  expect(wakeDescription(true, true, 'listening')).toMatch(/Listening for "Hey Exec"/);
  expect(wakeDescription(true, true, 'unavailable')).toMatch(/turn this off and on again/);
  expect(wakeDescription(true, true, 'needs_microphone')).toMatch(/microphone access first.*Permissions/);
});

test('it never claims to be listening while it is off, and voice off says so', () => {
  // Wrong outcome: "Listening" shown for a setting that is switched off.
  expect(wakeDescription(false, true, 'listening')).toMatch(/^Say "Hey Exec"/);
  expect(wakeDescription(true, true, 'off')).toMatch(/^Say "Hey Exec"/);
  expect(wakeDescription(false, true, 'needs_microphone')).toMatch(/^Say "Hey Exec"/);
  expect(wakeDescription(true, false, 'listening')).toBe('Turn on voice to use this.');
});

test('the copy avoids em dashes and internal jargon', () => {
  const all = [true, false].flatMap((wanted) => [true, false].flatMap((voiceOn) =>
    ([null, 'off', 'preparing', 'listening', 'unavailable', 'needs_microphone'] as const).map((s) => wakeDescription(wanted, voiceOn, s))));
  for (const line of all) expect(line).not.toMatch(/\u2014|sidecar|local service|handshake|transport|rejected|bridge/i);
});
