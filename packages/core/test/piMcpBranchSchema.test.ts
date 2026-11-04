import assert from 'node:assert/strict';
import test from 'node:test';
import { installPiMcpExtension, PI_MCP_EXTENSION_PATH } from '../src/harness-host/packs/pi/mcp/extension.js';
import type { PiExtensionAPI, PiExtensionContext } from '../src/harness-host/packs/pi/mcp/extensionTypes.js';

const canvasOpen = {
  type: 'object',
  oneOf: [
    { type: 'object', properties: { canvas: { type: 'string' } }, required: ['canvas'], additionalProperties: false },
    {
      type: 'object',
      properties: {
        create: {
          type: 'object',
          properties: { title: { type: 'string' }, worktree: { type: 'string' } },
          required: ['title'],
          additionalProperties: false,
        },
      },
      required: ['create'],
      additionalProperties: false,
    },
  ],
};

test('Pi model-visible canvas_open parameters expose nested create object and dispatch it intact', async () => {
  type Definition = Parameters<PiExtensionAPI['registerTool']>[0];
  type Before = (event: { systemPrompt: string }, context: PiExtensionContext) => unknown;
  const tools = new Map<string, Definition & { sourceInfo: { path: string } }>();
  const calls: Record<string, unknown>[] = [];
  let active: string[] = [];
  let before: Before | undefined;
  installPiMcpExtension(
    {
      on: (name, handler) => { if (name === 'before_agent_start') before = handler as Before; },
      getAllTools: () => [...tools.values()],
      getActiveTools: () => active,
      setActiveTools: (n: string[]) => { active = n; },
      registerTool: (tool) => tools.set(tool.name, { ...tool, sourceInfo: { path: PI_MCP_EXTENSION_PATH } }),
    },
    {
      generation: 0,
      wire: {
        request: async (req) => {
          if (req.type === 'catalog') {
            return { revision: 1, worktreePath: '/p', scoped: false, resumeSessionFile: null, instructions: '',
              tools: [{ name: 'canvas_open', inputSchema: canvasOpen }] };
          }
          calls.push(req);
          return { content: [{ type: 'text', text: 'ok' }] };
        },
      },
    },
  );
  assert.ok(before);
  await before({ systemPrompt: '' }, { cwd: '/p', sessionManager: { getSessionFile: () => undefined } });
  const tool = tools.get('canvas_open');
  assert.ok(tool);
  const params = tool.parameters;
  assert.ok(params.properties && typeof params.properties === 'object');
  const properties = params.properties as Record<string, unknown>;
  // Pi's Anthropic adapter sends only properties/required to the model.
  assert.deepEqual(properties.create, canvasOpen.oneOf[1].properties.create);
  assert.deepEqual(properties.canvas, { type: 'string' });
  assert.deepEqual(params.oneOf, canvasOpen.oneOf);
  assert.equal(params.required, undefined);
  const args = { create: { title: 'QA layout' } };
  await tool.execute('1', args, undefined);
  assert.deepEqual(calls[0].arguments, args);
});
