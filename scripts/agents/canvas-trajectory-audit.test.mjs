import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRollout, verdict } from './canvas-trajectory-audit.mjs';

const call = (at, code) => JSON.stringify({ timestamp: at, payload: { type: 'custom_tool_call', input: code } });
const out = (at, text) =>
  JSON.stringify({ timestamp: at, payload: { type: 'custom_tool_call_output', output: [{ type: 'input_text', text }] } });
const error = (message) =>
  `{"structuredContent":{"code":"invalid_arguments","message":${JSON.stringify(message)}},"isError":true}`;
const ok = '{"isError":false}';

test('counts calls, failures by reason, schema lookups and the time to the first render', () => {
  const metrics = auditRollout([
    call('2026-01-01T00:00:00.000Z', 'await tools.mcp__exec__canvas_open({create:{title:"x"}})'),
    out('2026-01-01T00:00:01.000Z', ok),
    call('2026-01-01T00:00:02.000Z', 'await tools.mcp__exec__canvas_tool_schema({name:"canvas_open"});await tools.mcp__exec__canvas_tool_schema({name:"canvas_read"})'),
    out('2026-01-01T00:00:03.000Z', error('That tool name is not listed.') + '\n' + ok),
    call('2026-01-01T00:00:04.000Z', 'await tools.mcp__exec__canvas_render_jsx({jsx:"<Frame/>"})'),
    out('2026-01-01T00:00:05.000Z', ok),
  ]);
  assert.equal(metrics.canvasCalls, 4);
  assert.equal(metrics.schemaCalls, 2);
  assert.equal(metrics.failed, 1);
  assert.deepEqual(metrics.failures, { 'invalid_arguments: That tool name is not listed.': 1 });
  assert.equal(metrics.secondsToFirstRender, 4);
});

test('keeps the whole failure message when it contains escaped quotes', () => {
  const message = 'An <Icon> name was not found. Use name="lucide:<name>" with no layer name.';
  const metrics = auditRollout([out('2026-01-01T00:00:00.000Z', error(message))]);
  assert.deepEqual(Object.keys(metrics.failures), [`invalid_arguments: ${message}`]);
});

test('a session with no first render never passes the timing criterion', () => {
  const metrics = auditRollout([call('2026-01-01T00:00:00.000Z', 'await tools.mcp__exec__canvas_open({})')]);
  assert.equal(metrics.secondsToFirstRender, undefined);
  const timing = verdict(metrics).find(([label]) => label.startsWith('seconds'));
  assert.equal(timing[2], false);
});

test('a clean, short, fast session passes every criterion; a failing one does not', () => {
  const clean = auditRollout([
    call('2026-01-01T00:00:00.000Z', 'await tools.mcp__exec__canvas_open({})'),
    call('2026-01-01T00:00:03.000Z', 'await tools.mcp__exec__canvas_render_jsx({})'),
    out('2026-01-01T00:00:04.000Z', ok),
  ]);
  assert.ok(verdict(clean).every(([, , pass]) => pass));
  const failing = auditRollout([out('2026-01-01T00:00:00.000Z', error('x'))]);
  assert.equal(verdict(failing)[0][2], false);
});

test('blank lines and unrelated entries are ignored', () => {
  const metrics = auditRollout(['', '  ', JSON.stringify({ payload: { type: 'message' } })]);
  assert.equal(metrics.canvasCalls, 0);
  assert.equal(metrics.failed, 0);
});
