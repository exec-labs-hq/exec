import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installGlobalErrorLogging, resetGlobalErrorLoggingForTests } from '../global-handlers.js';
import { createLogger, sanitize } from '../logger.js';
import { setLogTransportForTests, type ForwardedEvent } from '../transport.js';

describe('ui logger', () => {
  const sent: ForwardedEvent[] = [];
  let restore: () => void;

  beforeEach(() => {
    sent.length = 0;
    restore = setLogTransportForTests((event) => sent.push(event));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    restore();
    vi.restoreAllMocks();
  });

  it('forwards warnings and errors with the component and bounded message', () => {
    createLogger('pane-fault').warn('render failed', { scope: 'center' });
    expect(sent).toEqual([
      { level: 'warn', component: 'pane-fault', message: 'render failed', fields: '{"scope":"center"}' },
    ]);
  });

  it('does not forward debug or info', () => {
    const log = createLogger('x');
    log.debug('a');
    log.info('b');
    expect(sent).toEqual([]);
  });

  it('reduces an Error to its name and code, never message or stack text', () => {
    const failure = Object.assign(new Error('could not open /Users/a/secret-plan.md'), { code: 'enoent' });
    createLogger('files').error('open failed', { error: failure });
    const fields = sent[0]!.fields!;
    expect(JSON.parse(fields)).toEqual({ error: { name: 'Error', code: 'enoent' } });
    expect(fields).not.toContain('secret-plan');
  });

  it('redacts sensitive keys at any depth', () => {
    createLogger('auth').error('x', { headers: { Authorization: 'Bearer abc' }, sessionToken: 't', route: '/a' });
    expect(sent[0]!.fields).not.toContain('abc');
    expect(JSON.parse(sent[0]!.fields!)).toEqual({ headers: { Authorization: '[REDACTED]' }, sessionToken: '[REDACTED]', route: '/a' });
  });

  it('bounds long strings, deep objects, and the message', () => {
    expect(sanitize('x'.repeat(500), 0)).toHaveLength(203);
    expect(JSON.stringify(sanitize({ a: { b: { c: { d: 1 } } } }, 0))).toContain('[depth limit]');
    createLogger('x').warn('m'.repeat(500));
    expect(sent[0]!.message).toHaveLength(200);
  });

  it('a throwing transport never reaches the caller', () => {
    restore();
    restore = setLogTransportForTests(() => {
      throw new Error('ipc down');
    });
    expect(() => createLogger('x').error('boom')).not.toThrow();
  });

  it('handles BigInt, circular references, and throwing getters without throwing', () => {
    const circular: Record<string, unknown> = { count: 42n };
    circular.self = circular;
    const withThrowingGetter: Record<string, unknown> = { ok: 'yes' };
    Object.defineProperty(withThrowingGetter, 'explosive', {
      enumerable: true,
      get() {
        throw new Error('getter secret /Users/alice');
      },
    });

    expect(() =>
      createLogger('resilience').error('complex payload', {
        circular,
        withThrowingGetter,
      }),
    ).not.toThrow();

    expect(sent).toHaveLength(1);
    const fields = JSON.parse(sent[0]!.fields!) as Record<string, unknown>;
    expect(fields).toEqual({
      circular: { count: '42', self: '[circular]' },
      withThrowingGetter: { ok: 'yes', explosive: '[unreadable]' },
    });
    expect(sent[0]!.fields).not.toContain('/Users/alice');
  });

  it('reduces ServiceError, string reason, and unhandledrejection without leaking message or raw strings', () => {
    const serviceError = {
      code: 'ipc_timeout',
      message: 'secret path /Users/alice',
      retryable: true,
    };
    createLogger('ipc').error('call failed', {
      error: serviceError,
      nested: serviceError,
      reason: 'secret rejection text /Users/alice',
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.fields).not.toContain('/Users/alice');
    expect(sent[0]!.fields).not.toContain('secret rejection text');
    expect(JSON.parse(sent[0]!.fields!)).toEqual({
      error: { code: 'ipc_timeout', retryable: true },
      nested: { code: 'ipc_timeout', retryable: true },
      reason: { type: 'string' },
    });

    sent.length = 0;
    resetGlobalErrorLoggingForTests();
    installGlobalErrorLogging('console');

    const stringRejection = new Event('unhandledrejection') as PromiseRejectionEvent;
    Object.defineProperty(stringRejection, 'reason', { value: 'raw string secret /Users/alice' });
    window.dispatchEvent(stringRejection);

    const objectRejection = new Event('unhandledrejection') as PromiseRejectionEvent;
    Object.defineProperty(objectRejection, 'reason', {
      value: { code: 'ipc_timeout', message: 'secret path /Users/alice', retryable: true },
    });
    window.dispatchEvent(objectRejection);

    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]!.fields!)).toEqual({ reason: { type: 'string' } });
    expect(JSON.parse(sent[1]!.fields!)).toEqual({
      reason: { code: 'ipc_timeout', retryable: true },
    });
    expect(JSON.stringify(sent)).not.toContain('/Users/alice');
  });

  it('redacts signature and api-key variants', () => {
    createLogger('auth').error('request failed', {
      signature: 'sig-secret-123',
      webhookSignature: 'hmac-secret-456',
      'api-key': 'ak-secret-789',
      api_key: 'ak-secret-000',
    });
    const raw = sent[0]!.fields!;
    expect(raw).not.toContain('sig-secret');
    expect(raw).not.toContain('hmac-secret');
    expect(raw).not.toContain('ak-secret');
    expect(JSON.parse(raw)).toEqual({
      signature: '[REDACTED]',
      webhookSignature: '[REDACTED]',
      'api-key': '[REDACTED]',
      api_key: '[REDACTED]',
    });
  });

  it('truncates multi-byte UTF-8 message to <=200 bytes, sanitizes component, and replaces oversized fields', () => {
    const multiByteMessage = '🚀'.repeat(80);
    const oversizedFields: Record<string, string> = {};
    for (let i = 0; i < 15; i += 1) {
      oversizedFields[`field_${i}`] = 'x'.repeat(180);
    }

    createLogger('bad/component:name!@#').error(multiByteMessage, oversizedFields);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.component).toBe('bad-component-name---');
    expect(sent[0]!.component).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(new TextEncoder().encode(sent[0]!.message).length).toBeLessThanOrEqual(200);
    expect(sent[0]!.fields).toBe('{"truncated":true}');

    sent.length = 0;
    createLogger('').warn('');
    expect(sent[0]!.component).toBe('ui');
    expect(sent[0]!.message).toBe('unspecified');
  });
});
