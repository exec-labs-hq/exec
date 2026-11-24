import { useState } from 'react';
import { showErrorToast } from '../../../components/toast.js';
import { SettingsButton, SettingsGroup, SettingsRow, SettingsStatus } from '../../settings/public.js';
import { memoryToolsView, type MemoryToolsAction } from '../model/source-memory-tools.js';
import type { SourceDescriptor, SourceMcpConfigResult } from '../model/types.js';
import { MemoryConfirmDialog } from './MemoryConfirmDialog.js';

export interface SourceMemoryToolsProps {
  source: SourceDescriptor;
  onSetup: (sourceId: string) => Promise<SourceMcpConfigResult | void>;
}

const ACTION_LABEL: Record<Exclude<MemoryToolsAction, null>, string> = {
  set_up: 'Set up',
  update: 'Update',
  retry: 'Try again',
};

export function SourceMemoryTools({ source, onSetup }: SourceMemoryToolsProps): React.JSX.Element {
  const [lastResult, setLastResult] = useState<SourceMcpConfigResult | null>(null);
  const [isConfiguring, setIsConfiguring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const view = memoryToolsView(source, lastResult);

  const configure = async () => {
    try {
      setIsConfiguring(true);
      setError(null);
      const result = await onSetup(source.id);
      setLastResult(result ?? null);
      setConfirmOpen(false);
    } catch {
      const message = 'Setup did not finish. Try again.';
      setError(message);
      showErrorToast(message, `memory:mcp:${source.id}`);
    } finally {
      setIsConfiguring(false);
    }
  };

  return (
    <>
      <SettingsGroup title="Connection to agents">
        <SettingsRow
          title="Memory tools"
          description={view.description}
          control={
            <div className="flex items-center gap-2">
              {view.status && <SettingsStatus label={view.status.label} tone={view.status.tone} />}
              {view.action && (
                <SettingsButton
                  label={ACTION_LABEL[view.action]}
                  variant="secondary"
                  busy={isConfiguring}
                  onClick={() => setConfirmOpen(true)}
                />
              )}
            </div>
          }
        />
      </SettingsGroup>
      <MemoryConfirmDialog
        isOpen={confirmOpen}
        title={`Set up memory tools for ${source.display_name}`}
        description={`${source.display_name} will be allowed to use Exec memory_overview, memory_retrieve, and memory_remember without asking each time. Old Exec memory tool permissions will be removed. No other tools or permissions change.`}
        confirmLabel="Configure tools"
        isDanger={false}
        isBusy={isConfiguring}
        error={error}
        onConfirm={() => void configure()}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}
