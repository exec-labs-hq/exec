import type { UserMcpServer } from '../../../../platform/tauri/user-mcp-servers.js';

/** Parse user-entered JSON without including its potentially secret contents in errors. */
export function credentialObject(text: string): Record<string, string> | undefined {
  if (text.length > 65_536) throw new Error('invalid credentials');
  if (!text.trim()) return undefined;
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.values(value).some((item) => typeof item !== 'string')) throw new Error('invalid credentials');
  return value as Record<string, string>;
}

export function serverArguments(text: string): string[] {
  if (text.length > 65_536) throw new Error('invalid arguments');
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error('invalid arguments');
  return value as string[];
}


export function keepsSavedCredentials(server: UserMcpServer, draft: {
  harnessId: string; type: 'stdio' | 'http'; url: string; command: string; args: string;
}): boolean {
  if (server.harnessId !== draft.harnessId || server.type !== draft.type) return false;
  if (draft.type === 'http') return server.url === draft.url.trim();
  try {
    return server.command === draft.command.trim()
      && JSON.stringify(server.args ?? []) === JSON.stringify(serverArguments(draft.args));
  } catch { return false; }
}
