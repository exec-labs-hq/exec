import { afterEach, expect, it, vi } from 'vitest';
import { createLogger } from '../logger.js';
import { setLogTransportForTests, type ForwardedEvent } from '../transport.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('forwards a warning natively without any console call outside development', () => {
  vi.stubEnv('DEV', false);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const sent: ForwardedEvent[] = [];
  const restore = setLogTransportForTests((event) => sent.push(event));
  createLogger('prod-gate').warn('slow');
  createLogger('prod-gate').error('failed');
  restore();
  expect(sent.map((event) => event.level)).toEqual(['warn', 'error']);
  expect(warn).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
