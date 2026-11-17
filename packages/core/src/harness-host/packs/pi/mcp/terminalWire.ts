/** Native Pi owns its MCP child; the daemon supplies process-bound tool authority. */
import { browserToolDeveloperInstructions, execMcpFromEnv } from '../../../mcp/execMcpServer.js';
import { PiMcpClient } from './client.js';
import type { PiMcpExtensionWire } from './extensionWire.js';
import type { PiMcpCatalog } from './wire.js';

type Request = Parameters<PiMcpExtensionWire['request']>[0];

export class PiTerminalMcpWire {
  readonly required = true;
  private readonly client: PiMcpClient;
  private readonly startup: Promise<void>;
  private readonly worktreePath: string;
  private readonly instructions: string;
  private failure?: Error;
  private closed = false;
  private registered = false;
  private catalog?: PiMcpCatalog;

  constructor(env: Readonly<Record<string, string | undefined>> = process.env) {
    this.worktreePath = env.EXEC_WORKSPACE_PATH ?? env.EXEC_MCP_WORKSPACE_PATH ?? process.cwd();
    // An ambient conversation token never substitutes for native process admission.
    const server = execMcpFromEnv(env, { workspacePath: this.worktreePath, harnessId: 'pi' });
    if (!server) throw new Error('Exec tools are unavailable. Open a new terminal in Exec.');
    this.instructions = browserToolDeveloperInstructions(server);
    this.client = new PiMcpClient({ cwd: this.worktreePath,
      onDisconnected: () => { this.failure = new Error('Exec tools disconnected. Open a new terminal in Exec.'); },
    });
    this.startup = this.client.connect(server).catch(() => {
      this.failure = new Error('Exec tools could not be opened. Open a new terminal in Exec.');
    });
  }

  get failed(): boolean { return this.closed || this.failure !== undefined; }

  async request(request: Request, signal?: AbortSignal): Promise<unknown> {
    await this.startup;
    if (this.failed) throw this.failure ?? new Error('Exec tools are closed.');
    if (request.type === 'catalog') {
      const tools = [...this.client.listTools()];
      if (tools.length === 0) throw new Error('Exec tools are unavailable. Open a new terminal in Exec.');
      this.catalog = { revision: this.client.revision, worktreePath: this.worktreePath,
        scoped: false, resumeSessionFile: null, tools,
        instructions: [this.client.instructions, this.instructions].filter(Boolean).join('\n\n') };
      return this.catalog;
    }
    if (request.type === 'ready') {
      const expected = this.catalog?.tools.map(tool => tool.name).sort();
      if (request.error || !expected || request.revision !== this.catalog?.revision
        || request.revision !== this.client.revision
        || JSON.stringify([...request.toolNames].sort()) !== JSON.stringify(expected)) {
        throw new Error('Pi could not activate the Exec tools.');
      }
      this.registered = true;
      return {};
    }
    if (request.type === 'call') {
      if (!this.registered) throw new Error('Pi has not activated the Exec tools.');
      return this.client.callTool(request.name, request.arguments, signal);
    }
    return {};
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.client.close();
  }
}
