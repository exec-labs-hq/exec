import { useState } from 'react';
import { useLeaveGuard } from '../../../../components/navigation-guard/public.js';
import { USER_MCP_AGENTS, type UserMcpServer, type UserMcpServerInput } from '../../../../platform/tauri/user-mcp-servers.js';
import { SettingsButton, SettingsError, SettingsField, SettingsGroup, SettingsInput, SettingsRow } from '../../primitives/public.js';
import { McpDisclosure, McpSelect } from './McpControls.js';
import { credentialObject, keepsSavedCredentials, serverArguments } from '../model/server-input.js';

const EDITOR_CLASS = 'w-full rounded-sm border border-border bg-card px-2 py-1 font-mono type-caption text-foreground';

export function McpServerForm({ server, busy, onSave, onCancel }: {
  server: UserMcpServer | null;
  busy: boolean;
  onSave: (server: UserMcpServerInput) => Promise<boolean>;
  onCancel: () => void;
}): React.JSX.Element {
  const [name, setName] = useState(server?.name ?? '');
  const [harnessId, setHarnessId] = useState(server?.harnessId ?? 'claude_code');
  const [type, setType] = useState<'http' | 'stdio'>(server?.type ?? 'http');
  const [url, setUrl] = useState(server?.url ?? '');
  const [command, setCommand] = useState(server?.command ?? '');
  const [args, setArgs] = useState(JSON.stringify(server?.args ?? []));
  const [credentials, setCredentials] = useState('');
  const [enabled, setEnabled] = useState(server?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const initialArgs = JSON.stringify(server?.args ?? []);
  const dirty = name !== (server?.name ?? '')
    || harnessId !== (server?.harnessId ?? 'claude_code')
    || type !== (server?.type ?? 'http')
    || url !== (server?.url ?? '')
    || command !== (server?.command ?? '')
    || args !== initialArgs
    || credentials !== ''
    || enabled !== (server?.enabled ?? true);
  useLeaveGuard(async () => (dirty ? 'unsaved' : 'allow'));
  const selectedAgent = USER_MCP_AGENTS.find((agent) => agent.value === harnessId);
  const valid = selectedAgent && (type !== 'http' || selectedAgent.http) && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) && (type === 'http' ? url.trim() : command.trim());
  const save = async (): Promise<void> => {
    let input: UserMcpServerInput;
    try {
      const secrets = credentialObject(credentials);
      input = { ...(server ? { id: server.id } : {}), name, harnessId, type, enabled,
        ...(type === 'http' ? { url: url.trim(), ...(secrets === undefined ? {} : { headers: secrets }) }
          : { command: command.trim(), args: serverArguments(args), ...(secrets === undefined ? {} : { env: secrets }) }),
      };
    } catch {
      setError('Arguments must be a JSON list of text values. Credentials must be a JSON object with text values.');
      return;
    }
    setError(null);
    await onSave(input);
  };
  const keys = type === 'http' ? server?.headerKeys : server?.envKeys;
  const keepCredentials = server && keepsSavedCredentials(server, { harnessId, type, url, command, args });
  return <SettingsGroup title={server ? 'Edit tool server' : 'Add tool server'}>
    <SettingsField id="user-mcp-name" label="Name" hint="Use a short name without spaces, such as github.">
      <SettingsInput id="user-mcp-name" value={name} onChange={setName} disabled={busy} placeholder="github" />
    </SettingsField>
    <SettingsField id="user-mcp-agent" label="Use with" hint="Choose an agent Exec can set up. Other terminal apps keep their own MCP settings.">
      <McpSelect id="user-mcp-agent" value={harnessId} disabled={busy} onChange={(value) => {
        const agent = USER_MCP_AGENTS.find((candidate) => candidate.value === value);
        if (!agent) return;
        setHarnessId(value);
        if (!agent.http) setType('stdio');
        setCredentials('');
      }}>
        {(['managed', 'terminal'] as const).map((kind) => <optgroup key={kind} label={kind === 'managed' ? 'Managed agents' : 'Terminal agents'}>
          {USER_MCP_AGENTS.filter((agent) => agent.kind === kind).map((agent) => <option key={agent.value} value={agent.value}>{agent.label}</option>)}
        </optgroup>)}
      </McpSelect>
    </SettingsField>
    <SettingsField id="user-mcp-type" label="Connect using" hint={selectedAgent?.http ? undefined : "This agent supports local commands only."}>
      <McpSelect id="user-mcp-type" value={type} disabled={busy} onChange={(value) => {
        if (value !== 'stdio' && (value !== 'http' || !selectedAgent?.http)) return;
        setType(value);
        setCredentials('');
      }}>
        <option value="http" disabled={!selectedAgent?.http}>Web address</option><option value="stdio">Local command</option>
      </McpSelect>
    </SettingsField>
    {type === 'http' ? <SettingsField id="user-mcp-url" label="Server address" hint={selectedAgent?.kind === 'terminal'
      ? 'Use an address without a query string. Add sign-in details under Request headers.'
      : 'Paste the MCP address supplied by the service.'}>
      <SettingsInput id="user-mcp-url" value={url} onChange={setUrl} disabled={busy} placeholder="https://example.com/mcp" />
    </SettingsField> : <>
      <SettingsField id="user-mcp-command" label="Command" hint="Enter the program name or path, with arguments below.">
        <SettingsInput id="user-mcp-command" value={command} onChange={setCommand} disabled={busy} placeholder="npx" />
      </SettingsField>
      <SettingsField id="user-mcp-args" label="Arguments" hint="Paste the argument list supplied with the server instructions.">
        <textarea id="user-mcp-args" className={EDITOR_CLASS} value={args} rows={3} disabled={busy} onChange={(event) => setArgs(event.target.value)} placeholder='["-y", "server-package"]' />
      </SettingsField>
    </>}
    <McpDisclosure label="Credentials and more options">
      <SettingsField id="user-mcp-credentials" label={type === 'http' ? 'Request headers' : 'Environment variables'} hint={server
        ? keepCredentials ? `Leave blank to keep saved values. Use {} to clear them. Saved keys: ${keys?.join(', ') || 'none'}.`
          : 'Enter credentials again for the changed agent or server. Previously saved values will be removed.'
        : 'Only add these if the server instructions require them. Values are saved in your system credential store.'}>
        <textarea id="user-mcp-credentials" className={EDITOR_CLASS} rows={3} value={credentials} disabled={busy} autoComplete="off" spellCheck={false} onChange={(event) => setCredentials(event.target.value)} placeholder={type === 'http' ? '{"Authorization": "Bearer ..."}' : '{"API_KEY": "..."}'} />
      </SettingsField>
      <SettingsRow title="Use this server" description="Make its tools available to the selected agent." control={<input type="checkbox" aria-label="Use this server" checked={enabled} disabled={busy} onChange={(event) => setEnabled(event.target.checked)} />} />
    </McpDisclosure>
    {error && <SettingsError message={error} onDismiss={() => setError(null)} />}
    <SettingsRow title={selectedAgent?.kind === 'terminal' ? 'Available in new terminals' : 'Available in new chats'}
      description={selectedAgent?.kind === 'terminal' ? 'Running terminals keep their current tools. Open a new terminal to use changes.'
        : 'Running chats keep their current tools. Start a new chat to use changes.'} control={<>
      <SettingsButton label="Cancel" disabled={busy} onClick={onCancel} />
      <SettingsButton label="Save server" variant="primary" disabled={!valid} busy={busy} onClick={() => { void save(); }} />
    </>} />
  </SettingsGroup>;
}
