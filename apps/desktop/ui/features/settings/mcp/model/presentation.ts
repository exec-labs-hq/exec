import type { McpClientConnection, McpToolset } from '../../../../platform/tauri/mcp-clients.js';

export const MCP_TOOL_LABELS: Record<McpToolset, { label: string; description: string }> = {
  browser: { label: 'Browser', description: 'Read and interact with web pages' },
  computer: { label: 'Computer', description: 'Use desktop apps' },
  canvas: { label: 'Canvas', description: 'Work with visual designs' },
  video: { label: 'Video', description: 'Edit timelines, motion graphics and exports' },
  artifacts: { label: 'Interactive pages', description: 'Work with pages and interactive content' },
  memory: { label: 'Memory', description: 'Use saved project notes' },
  swarm: { label: 'Agent teams', description: 'Coordinate multiple agents' },
};

export const MCP_STATUS_LABELS: Record<McpClientConnection['status'], string> = {
  active: 'Active', expired: 'Expired', revoked: 'Disconnected', needs_approval: 'Needs approval',
};
