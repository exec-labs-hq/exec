import { expect, it } from 'vitest';
import { MCP_TOOLSETS } from '../../../../platform/tauri/mcp-clients.js';
import { MCP_TOOL_LABELS } from '../model/presentation.js';

it('labels every approvable toolset in plain words, including video', () => {
  expect(MCP_TOOLSETS).toContain('video');
  for (const toolset of MCP_TOOLSETS) {
    const entry = MCP_TOOL_LABELS[toolset];
    expect(entry.label.length, toolset).toBeGreaterThan(0);
    expect(entry.description, toolset).not.toMatch(/sidecar|local service|handshake|transport|rejected|bridge|\u2014/i);
  }
});
