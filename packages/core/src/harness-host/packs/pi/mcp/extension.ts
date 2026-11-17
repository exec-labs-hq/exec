import { resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openPiMcpRuntimeWire } from './runtimeWire.js';
import { piMcpToolResult } from './extensionResult.js';
import { isRecord, parsePiMcpCatalog } from './wire.js';
import { projectBranchProperties } from './schemaProjection.js';
import type { PiMcpCatalog } from './wire.js';
import type { PiExtensionAPI, PiExtensionContext } from './extensionTypes.js';
import type { PiMcpExtensionWire } from './extensionWire.js';

interface SharedRuntime {
  wire: Pick<PiMcpExtensionWire, 'request'> & {
    readonly failed?: boolean;
    readonly required?: boolean;
    close?: () => Promise<void>;
  };
  generation: number;
  binding?: Pick<PiMcpCatalog, 'scoped' | 'resumeSessionFile'>;
  resumeConsumed?: boolean;
  scopedFailed?: boolean;
}
const runtimeKey = Symbol.for('exec.pi.mcp.runtime.v1');
export const PI_MCP_EXTENSION_PATH = canonicalPath(fileURLToPath(import.meta.url));

function canonicalPath(path: string): string {
  try { return realpathSync.native(path); } catch { return resolve(path); }
}

function assertSupportedApi(pi: PiExtensionAPI, ctx: PiExtensionContext): void {
  if (typeof pi?.on !== 'function' || typeof pi?.registerTool !== 'function' ||
      typeof pi?.getAllTools !== 'function' || typeof pi?.getActiveTools !== 'function' ||
      typeof pi?.setActiveTools !== 'function' || typeof ctx?.cwd !== 'string' ||
      typeof ctx?.sessionManager?.getSessionFile !== 'function') {
    throw new Error('This Pi version does not support Exec tools.');
  }
}

/** The process runtime survives /reload without opening another pipe reader or MCP client. */
function processRuntime(): SharedRuntime {
  const globals = globalThis as unknown as Record<symbol, SharedRuntime | undefined>;
  return (globals[runtimeKey] ??= { wire: openPiMcpRuntimeWire(), generation: 0 });
}

export default function extension(pi: PiExtensionAPI): void {
  installPiMcpExtension(pi, processRuntime());
}

/** Injectable runtime keeps tests independent from Pi packages and OS descriptors. */
export function installPiMcpExtension(pi: PiExtensionAPI, runtime: SharedRuntime): void {
  const generation = ++runtime.generation;
  const registered = new Map<string, string>();
  let catalog: PiMcpCatalog | undefined;
  let refreshPromise: Promise<void> | undefined;
  const isCurrent = () => runtime.generation === generation;
  const isScopedUnavailable = () =>
    Boolean((runtime.binding?.scoped || runtime.wire.required) && (runtime.scopedFailed || !catalog || runtime.wire.failed));

  const reportReadyError = async (ctx: PiExtensionContext | undefined) => {
    if (!isCurrent()) return;
    await runtime.wire
      .request({
        type: 'ready',
        revision: catalog?.revision ?? 0,
        sessionFile: ctx?.sessionManager?.getSessionFile?.() ?? null,
        toolNames: [],
        error: 'Exec tools could not be initialized.',
      })
      .catch(() => {});
  };

  const refresh = (ctx: PiExtensionContext): Promise<void> => {
    if (!isCurrent()) return Promise.reject(new Error('Exec tools extension was reloaded.'));
    return (refreshPromise ??= (async () => {
      assertSupportedApi(pi, ctx);
      const next = parsePiMcpCatalog(await runtime.wire.request({ type: 'catalog' }));
      if (!isCurrent()) throw new Error('Exec tools extension was reloaded.');
      runtime.binding = {
        scoped: runtime.binding?.scoped === true || next.scoped,
        resumeSessionFile: next.resumeSessionFile,
      };
      if (canonicalPath(ctx.cwd) !== canonicalPath(next.worktreePath)) {
        throw new Error('Exec tools belong to a different project.');
      }
      if (runtime.binding.scoped && next.tools.length === 0) {
        throw new Error('Exec tools are unavailable.');
      }
      // Older Pi cannot unregister definitions, so bound cumulative catalog churn.
      if (new Set([...registered.keys(), ...next.tools.map((tool) => tool.name)]).size > 256) {
        throw new Error('Exec tool catalog changed too many times. Restart this conversation.');
      }
      const existing = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
      for (const tool of next.tools) {
        const prior = existing.get(tool.name);
        if (
          prior &&
          (!registered.has(tool.name) ||
            canonicalPath(prior.sourceInfo?.path ?? '') !== PI_MCP_EXTENSION_PATH)
        ) {
          throw new Error(`Exec tool name conflicts with an existing tool: ${tool.name}`);
        }
      }
      const previousNames = new Set(registered.keys());
      for (const tool of next.tools) {
        const signature = JSON.stringify(tool);
        if (registered.get(tool.name) === signature) continue;
        pi.registerTool({
          name: tool.name,
          label: tool.name,
          description: tool.description ?? tool.name,
          // Pi accepts plain JSON Schema; branch properties are projected so the model sees them.
          parameters: projectBranchProperties(tool.inputSchema),
          execute: async (_id, args, signal) => {
            if (!isCurrent() || isScopedUnavailable() || !catalog?.tools.some((item) => item.name === tool.name)) {
              throw new Error('This Exec tool is no longer available.');
            }
            return piMcpToolResult(
              await runtime.wire.request({ type: 'call', name: tool.name, arguments: args }, signal),
            );
          },
        });
        registered.set(tool.name, signature);
      }
      catalog = next;
      runtime.scopedFailed = false;
      const nextNames = new Set(next.tools.map((tool) => tool.name));
      const active = pi
        .getActiveTools()
        .filter((name) => !previousNames.has(name) || nextNames.has(name));
      pi.setActiveTools([...new Set([...active, ...nextNames])]);
      const effective = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
      const activeNames = new Set(pi.getActiveTools());
      for (const name of nextNames) {
        if (
          canonicalPath(effective.get(name)?.sourceInfo?.path ?? '') !== PI_MCP_EXTENSION_PATH ||
          !activeNames.has(name)
        ) {
          throw new Error('Exec tool registration did not become active.');
        }
      }
    })()
      .catch((error: unknown) => {
        catalog = undefined;
        if (runtime.binding?.scoped) runtime.scopedFailed = true;
        if (isCurrent() && typeof pi?.setActiveTools === 'function' && typeof pi?.getActiveTools === 'function') {
          pi.setActiveTools(
            runtime.binding?.scoped ? [] : pi.getActiveTools().filter((name) => !registered.has(name)),
          );
        }
        throw error;
      })
      .finally(() => {
        refreshPromise = undefined;
      }));
  };

  pi.on('session_start', async (_event, ctx) => {
    try {
      await refresh(ctx);
      await runtime.wire.request({
        type: 'ready',
        revision: catalog!.revision,
        sessionFile: ctx.sessionManager.getSessionFile() ?? null,
        toolNames: catalog!.tools.map((tool) => tool.name),
      });
    } catch {
      await reportReadyError(ctx);
    }
  });

  pi.on('before_agent_start', async (event, ctx) => {
    const sections =
      isRecord(event.systemPromptOptions) && isRecord(event.systemPromptOptions.sections)
        ? event.systemPromptOptions.sections
        : undefined;
    // Pi can reuse structured sections; unavailable tools must not retain old guidance.
    if (sections) delete sections.exec_tools;
    try {
      await refresh(ctx);
      // Native startup may recover after session_start; acknowledge the active catalog before a turn.
      if (runtime.wire.required) {
        await runtime.wire.request({
          type: 'ready', revision: catalog!.revision,
          sessionFile: ctx.sessionManager.getSessionFile() ?? null,
          toolNames: catalog!.tools.map((tool) => tool.name),
        });
      }
    } catch (error) {
      if (runtime.binding?.scoped || runtime.wire.required) {
        runtime.scopedFailed = true;
        ctx?.abort?.();
        await reportReadyError(ctx);
        throw error;
      }
      return;
    }
    if (catalog?.instructions) {
      if (sections) sections.exec_tools = catalog.instructions;
      else return { systemPrompt: `${event.systemPrompt}\n\n${catalog.instructions}` };
    }
  });

  pi.on('agent_start', (_event, ctx) => {
    if (isCurrent() && isScopedUnavailable()) ctx?.abort?.();
  });

  pi.on('tool_call', (event, ctx) => {
    if (!isCurrent()) return;
    if (isScopedUnavailable()) {
      ctx?.abort?.();
      return { block: true, terminate: true, reason: 'Exec tools are unavailable.' };
    }
    if (
      registered.has(event.toolName) &&
      !catalog?.tools.some((item) => item.name === event.toolName)
    ) {
      return { block: true, reason: 'This Exec tool is no longer available.' };
    }
  });

  pi.on('tool_result', (event) => {
    if (!isCurrent() || !registered.has(event.toolName) || !isRecord(event.details)) return;
    const marker = event.details.execMcp;
    if (isRecord(marker) && typeof marker.isError === 'boolean') return { isError: marker.isError };
  });

  pi.on('session_before_switch', (event) => {
    const binding = runtime.binding;
    if (!isCurrent() || !binding?.scoped) return;
    if (
      !runtime.resumeConsumed &&
      binding.resumeSessionFile &&
      event.targetSessionFile === binding.resumeSessionFile
    ) {
      runtime.resumeConsumed = true;
      return;
    }
    return { cancel: true };
  });
  pi.on('session_before_fork', () => {
    if (isCurrent() && runtime.binding?.scoped) return { cancel: true };
  });
  pi.on('session_shutdown', async event => {
    if (isCurrent() && (!event.reason || event.reason === 'quit')) await runtime.wire.close?.();
  });
}
