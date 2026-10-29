import { useState } from 'react';
import { ToolGlyph } from '../../../../components/icons/index.js';
import { SettingsHeader, SettingsSegmented } from '../../primitives/public.js';
import { McpConnectionsPanel } from './McpConnectionsPanel.js';
import { McpServersPanel } from './McpServersPanel.js';

export function McpSettingsPage(): React.JSX.Element {
  const [direction, setDirection] = useState<'servers' | 'clients'>('servers');
  return <>
    <SettingsHeader id="settings-section-heading" title="MCP connections" icon={ToolGlyph}
      description="Connect Exec to other apps and tools." />
    <div className="mt-6 flex flex-wrap">
      <SettingsSegmented value={direction} onChange={setDirection} ariaLabel="Connection type" options={[
        { value: 'servers', label: 'Tools for Exec' }, { value: 'clients', label: 'Exec in other apps' },
      ]} />
    </div>
    {direction === 'servers' ? <McpServersPanel /> : <McpConnectionsPanel />}
  </>;
}
