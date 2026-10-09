import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOL_TITLE_FALLBACK, nonBlank, toolTitle } from '../src/harness-host/toolTitle.js';

test('nonBlank keeps real text, trimmed, and rejects everything that would render as nothing', () => {
  assert.equal(nonBlank('  Update README '), 'Update README');
  for (const empty of ['', '   ', '\n\t', undefined, null, 0, {}, []]) {
    assert.equal(nonBlank(empty), undefined);
  }
});

test('a vendor title wins, then the vendor tool name, then a neutral noun', () => {
  assert.equal(toolTitle({ title: 'Update README', toolName: 'edit' }), 'Update README');
  // MCP tools report an empty title. The empty string must not shadow the tool name.
  assert.equal(toolTitle({ title: '', toolName: 'exec_memory_retrieve' }), 'exec_memory_retrieve');
  assert.equal(toolTitle({ title: '  ', toolName: ' exec_memory_overview ' }), 'exec_memory_overview');
  assert.equal(toolTitle({ title: '', toolName: '' }), TOOL_TITLE_FALLBACK);
  assert.equal(toolTitle({}), TOOL_TITLE_FALLBACK);
  assert.equal(toolTitle({ toolName: undefined, fallback: 'OpenCode tool' }), 'OpenCode tool');
});
