/**
 * Regression tests proving vendor errors (including raw JSON, HTTP/RPC codes,
 * billing/subscription lapses, and expired OAuth sessions) translate into
 * clear, non-programmatic human messages across Claude Code and ACP packs.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import * as acp from '@agentclientprotocol/sdk';

import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import { KimiCodeAdapter } from '../src/harness-host/packs/kimi_code/index.js';
import { classifyVendorFailure, sanitizeVendorErrorMessage } from '../src/harness-host/vendorErrorMessage.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';

test('vendorErrorMessage unpacks JSON errors and strips RPC/HTTP codes into plain English', () => {
  const jsonBilling = classifyVendorFailure(
    'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}',
    'Claude Code',
    'Claude Code could not complete this task.',
  );
  assert.equal(jsonBilling.code, 'needs_sign_in');
  assert.ok(!jsonBilling.message.includes('{') && !jsonBilling.message.includes('}'));
  assert.match(jsonBilling.message, /Your credit balance is too low/i);

  const cryptic402 = classifyVendorFailure(
    '{"error":{"code":"insufficient_quota","message":"Payment Required"}}',
    'Codex',
    'Codex could not complete this task.',
  );
  assert.equal(cryptic402.code, 'needs_sign_in');
  assert.ok(!cryptic402.message.includes('{'));
  assert.match(cryptic402.message, /subscription, credits, or payment method needs attention/i);

  const claudeExpired = classifyVendorFailure(
    'Failed to authenticate: OAuth session expired and could not be refreshed',
    'Claude Code',
    'Claude Code could not complete this task.',
  );
  assert.equal(claudeExpired.code, 'needs_sign_in');
  assert.equal(
    claudeExpired.message,
    'Failed to authenticate: OAuth session expired and could not be refreshed.',
  );

  const kimiSub = classifyVendorFailure(
    '-32000: 403 error: Your current subscription does not have access to Kimi Code right now',
    'Kimi Code',
    'Kimi Code could not complete that task.',
  );
  assert.equal(kimiSub.code, 'needs_sign_in');
  assert.equal(
    kimiSub.message,
    'Your current subscription does not have access to Kimi Code right now.',
  );

  assert.equal(sanitizeVendorErrorMessage('IPC sidecar bridge handshake rejected', 'Codex'), '');
});

test('Claude Code suppresses synthetic API-error assistant bubbles and emits durable error with exact reason', async () => {
  const events: HarnessEvent[] = [];
  const adapter = new ClaudeCodeAdapter({
    emit: (_sid, ev) => events.push(ev.event),
    executablePath: '/usr/local/bin/claude',
    detectFn: async () => ({
      installed: true,
      version: '2.1.112',
      configPath: '/tmp/.claude.json',
      configPresent: true,
    }),
    queryFactory: ((params: { prompt: AsyncIterable<unknown>; options?: { sessionId?: string } }) => {
      async function* messages() {
        for await (const _ of params.prompt) {
          yield {
            type: 'system',
            subtype: 'init',
            session_id: params.options?.sessionId,
            model: 'claude-sonnet-4-6',
            tools: [],
            slash_commands: [],
          };
          yield {
            type: 'assistant',
            isApiErrorMessage: true,
            error: 'authentication_failed',
            message: {
              id: 'msg-err-1',
              content: [
                {
                  type: 'text',
                  text: 'Failed to authenticate. API Error: 401 {"type":"error","error":{"message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}}',
                },
              ],
            },
          };
          yield {
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            errors: ['Failed to authenticate: OAuth session expired and could not be refreshed'],
            result: 'Failed to authenticate: OAuth session expired and could not be refreshed',
          };
          break;
        }
      }
      const stream = messages() as ReturnType<
        NonNullable<ConstructorParameters<typeof ClaudeCodeAdapter>[0]['queryFactory']>
      >;
      Object.assign(stream, {
        initializationResult: async () => ({ models: [], commands: [] }),
        interrupt: async () => undefined,
        setModel: async () => undefined,
        setPermissionMode: async () => undefined,
        close: () => undefined,
      });
      return stream;
    }) as NonNullable<ConstructorParameters<typeof ClaudeCodeAdapter>[0]['queryFactory']>,
  });

  const ready = await adapter.create({
    bindingGeneration: 1,
    sessionId: 'claude-conv-1',
    threadId: 'thread-1',
    worktreePath: '/tmp/wt',
  });
  await adapter.send(ready.session, 'hello', { execTurnId: 'turn-1' });
  await new Promise((resolve) => setTimeout(resolve, 25));

  const assistantDeltas = events.filter((e) => e.kind === 'message_delta');
  assert.equal(assistantDeltas.length, 0, 'synthetic API error bubble must not emit message_delta');

  const errorEvent = events.find((e) => e.kind === 'error');
  assert.ok(errorEvent && errorEvent.kind === 'error', 'durable error event must be emitted');
  assert.equal(errorEvent.failure.code, 'needs_sign_in');
  assert.match(errorEvent.failure.message, /OAuth session expired/i);
  assert.ok(!errorEvent.failure.message.includes('{'));
  await adapter.close(ready.session);
});

test('ACP packs preserve clean non-programmatic vendor error details on prompt failure', async () => {
  const events: HarnessEvent[] = [];
  let onError: () => void = () => undefined;
  const errorSeen = new Promise<void>((resolve) => {
    onError = resolve;
  });
  const kimi = new KimiCodeAdapter({
    emit: (_sid, ev) => {
      events.push(ev.event);
      if (ev.event.kind === 'error') onError();
    },
    detectFn: async () => ({
      installed: true,
      version: '2.3.1',
      codeHome: '/tmp/k',
      configPath: '/tmp/k/c',
      configPresent: true,
    }),
    connectionFactory: async () => ({
      client: {
        newSession: async () => ({ sessionId: 'kimi-s1' }) as acp.NewSessionResponse,
        prompt: async () => {
          throw new acp.RequestError(
            -32603,
            '403 error: Your current subscription does not have access to Kimi Code right now.',
          );
        },
        resumeSession: async () => ({}) as acp.ResumeSessionResponse,
        cancel: async () => undefined,
        close: async () => undefined,
      },
      close: async () => undefined,
    }),
  });

  const ready = await kimi.create({
    bindingGeneration: 1,
    sessionId: 'kimi-conv-1',
    threadId: 't1',
    worktreePath: '/tmp/wt',
  });
  kimi.bound(ready.session);
  await kimi.send(ready.session, 'ping', { execTurnId: 'turn-k1' });
  // send() only dispatches the prompt; the vendor failure is delivered asynchronously.
  await Promise.race([errorSeen, new Promise((_, reject) => setTimeout(() => reject(new Error('no error event')), 2000).unref())]);

  const errEv = events.find((e) => e.kind === 'error');
  assert.ok(errEv && errEv.kind === 'error');
  assert.equal(errEv.failure.code, 'needs_sign_in');
  assert.equal(
    errEv.failure.message,
    'Your current subscription does not have access to Kimi Code right now.',
  );
  await kimi.close(ready.session);
});
