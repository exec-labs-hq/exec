import { afterAll as afterSuite, afterEach as afterCase, beforeAll as beforeSuite,
  beforeEach as beforeCase, describe as suite, expect, test as caseTest, vi } from 'vitest';

export { expect } from 'vitest';
export const describe = Object.assign(suite, { if: suite.runIf });
export const test = new Proxy(Object.assign(caseTest, { if: caseTest.runIf }), {
  apply(target, receiver, args) {
    const [name, fn, options] = args;
    return Reflect.apply(target, receiver,
      typeof options === 'object' ? [name, options, fn] : args);
  },
});
export const it = test;
type HookTimeout = number | { timeout?: number };
const timeoutMs = (timeout?: HookTimeout) => typeof timeout === 'object' ? timeout.timeout : timeout;
export const beforeAll = (fn: Parameters<typeof beforeSuite>[0], timeout?: HookTimeout) => beforeSuite(fn, timeoutMs(timeout));
export const beforeEach = (fn: Parameters<typeof beforeCase>[0], timeout?: HookTimeout) => beforeCase(fn, timeoutMs(timeout));
export const afterAll = (fn: Parameters<typeof afterSuite>[0], timeout?: HookTimeout) => afterSuite(fn, timeoutMs(timeout));
export const afterEach = (fn: Parameters<typeof afterCase>[0], timeout?: HookTimeout) => afterCase(fn, timeoutMs(timeout));
export const mock = Object.assign(vi.fn, { module: vi.mock });
export const spyOn = vi.spyOn;
export const setDefaultTimeout = (timeout: number) => vi.setConfig({ testTimeout: timeout });

expect.extend({
  toBeString(received: unknown) {
    return {
      pass: typeof received === 'string',
      message: () => `Expected ${String(received)} to be a string`,
    };
  },
  toStartWith(received: unknown, expected: string) {
    return {
      pass: typeof received === 'string' && received.startsWith(expected),
      message: () => `Expected ${String(received)} to start with ${expected}`,
    };
  },
  toEndWith(received: unknown, expected: string) {
    return {
      pass: typeof received === 'string' && received.endsWith(expected),
      message: () => `Expected ${String(received)} to end with ${expected}`,
    };
  },
});
