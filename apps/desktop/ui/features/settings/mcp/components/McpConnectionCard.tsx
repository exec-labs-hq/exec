import { useEffect, useRef, useState } from 'react';
import { mcpClientConfig, type McpClientConnection, type McpConfigClient } from '../../../../platform/tauri/mcp-clients.js';
import { SettingsButton, SettingsError, SettingsField, SettingsGroup, SettingsRow } from '../../primitives/public.js';
import { McpDisclosure, McpSelect } from './McpControls.js';
import { MCP_STATUS_LABELS, MCP_TOOL_LABELS } from '../model/presentation.js';

const CLIENTS: readonly [McpConfigClient, string][] = [
  ['generic', 'Other MCP app'], ['cursor', 'Cursor'], ['vscode', 'VS Code'],
  ['claude_code', 'Claude Code'], ['zed', 'Zed'], ['windsurf', 'Windsurf'],
  ['antigravity', 'Antigravity'],
];

export function McpConnectionCard({ connection, busy, onRevoke }: {
  connection: McpClientConnection;
  busy: boolean;
  onRevoke: (id: string) => Promise<boolean>;
}): React.JSX.Element {
  const [client, setClient] = useState<McpConfigClient>('generic');
  const [config, setConfig] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const status = connection.status === 'active'
    ? connection.activeSessions > 0 ? `Connected · ${connection.activeSessions} ${connection.activeSessions === 1 ? 'chat' : 'chats'}` : 'Ready to connect'
    : MCP_STATUS_LABELS[connection.status];
  useEffect(() => { setConfig(null); setCopied(false); setLoading(false); setError(null); generation.current++; }, [client, connection.connectionId, connection.status]);
  useEffect(() => () => { generation.current++; }, []);
  const preview = async (): Promise<void> => {
    const current = ++generation.current;
    setLoading(true);
    setCopied(false);
    setError(null);
    try {
      const result = await mcpClientConfig(connection.connectionId, client);
      if (current === generation.current) setConfig(result.config);
    } catch {
      if (current === generation.current) setError('Setup instructions could not be loaded. Try again.');
    } finally { if (current === generation.current) setLoading(false); }
  };
  const copy = async (): Promise<void> => {
    if (!config || loading) return;
    const current = generation.current;
    setCopied(false);
    setError(null);
    try {
      await navigator.clipboard.writeText(config);
      if (current === generation.current) setCopied(true);
    } catch {
      if (current === generation.current) setError('Could not copy. Select the configuration and copy it manually.');
    }
  };
  return (
    <SettingsGroup title={connection.label} note={status}>
      <SettingsRow title={<span className="break-all">{connection.workspacePath}</span>} description={connection.toolsets.map((toolset) => MCP_TOOL_LABELS[toolset].label).join(', ')} control={<SettingsButton label="Disconnect" variant="danger" busy={busy} disabled={connection.status !== 'active' && connection.status !== 'needs_approval'} onClick={() => { void onRevoke(connection.connectionId); }} />} />
      <SettingsRow title={connection.allowWrite ? 'Changes allowed' : connection.allowExternal ? 'Sending data and paid actions allowed' : 'View only'} description={`Expires ${new Date(connection.expiresAt).toLocaleDateString()}`} hint={[
        ...(connection.allowExternal ? ['Sending data and paid actions allowed'] : []),
        ...(connection.allowPersonalMemory ? ['Personal notes included'] : []),
      ].join(' · ')} />
      {(connection.status === 'needs_approval' || connection.status === 'expired') && <SettingsRow title="New approval required" description="Add a new connection and review its folder and permissions, then replace the setup configuration in your coding app." />}
      {connection.status === 'active' && <McpDisclosure label="Setup instructions">
        <SettingsField id={`mcp-client-${connection.connectionId}`} label="Coding app" hint="Choose your app, then copy the configuration into its MCP settings.">
          <div className="flex gap-2">
            <McpSelect id={`mcp-client-${connection.connectionId}`} value={client} disabled={loading} onChange={(value) => setClient(value as McpConfigClient)}>
              {CLIENTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </McpSelect>
            <SettingsButton label="Show config" busy={loading} onClick={() => { void preview(); }} />
            <SettingsButton label={copied ? 'Copied' : 'Copy configuration'} disabled={!config || loading} onClick={() => { void copy(); }} />
          </div>
        </SettingsField>
        {config && <SettingsField id={`mcp-config-${connection.connectionId}`} label="Configuration" hint="Copy this into your app's MCP settings. Credentials stay in your system credential store.">
          <textarea id={`mcp-config-${connection.connectionId}`} readOnly value={config} rows={8} className="w-full resize-y rounded-sm border border-border bg-card px-2 py-1 font-mono type-caption text-foreground" onFocus={(event) => event.currentTarget.select()} />
        </SettingsField>}
      </McpDisclosure>}
      {error && <SettingsError message={error} />}
    </SettingsGroup>
  );
}
