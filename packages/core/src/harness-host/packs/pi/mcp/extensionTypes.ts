/** Structural subset of Pi's public extension API, compatible with 0.84.1+. */
export interface PiExtensionContext {
  cwd: string;
  sessionManager: { getSessionFile(): string | undefined };
  abort?: () => void;
}

export type PiToolContent =
  { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface PiToolResult {
  content: PiToolContent[];
  details: { execMcp: { isError: boolean; structuredContent?: unknown } };
}

interface PiToolDefinition {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<PiToolResult>;
}

export interface PiExtensionAPI {
  on<K extends keyof PiExtensionEvents>(
    event: K,
    handler: (event: PiExtensionEvents[K], ctx: PiExtensionContext) => unknown,
  ): unknown;
  registerTool(tool: PiToolDefinition): void;
  getAllTools(): { name: string; sourceInfo: { path: string } }[];
  getActiveTools(): string[];
  setActiveTools(names: string[]): void;
}

interface PiExtensionEvents {
  session_start: unknown;
  before_agent_start: { systemPrompt: string; systemPromptOptions?: unknown };
  agent_start: unknown;
  tool_call: { toolCallId: string; toolName: string; input: Record<string, unknown> };
  tool_result: { toolName: string; details?: unknown };
  session_before_switch: { targetSessionFile?: string };
  session_before_fork: unknown;
  session_shutdown: { reason?: 'quit' | 'reload' | 'new' | 'resume' | 'fork' };
}
