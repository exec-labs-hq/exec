import { useState } from 'react';
import { isRemoteHostId } from '../../../platform/tauri/hosts.js';
import { resolveMemoryConflict } from '../api/client.js';
import { memoryErrorMessage } from '../model/draft.js';
import type { MemoryRecoveryConflict } from '../model/recovery.js';
import type { NoteReadRef, ProjectSummary } from '../model/types.js';
import { projectDisplayText } from '../model/project-labels.js';
import { SettingsButton, SettingsError, SettingsGroup } from '../../settings/public.js';
import { MemoryMarkdown } from './MemoryMarkdown.js';

interface Props {
  conflicts: MemoryRecoveryConflict[];
  readRef?: NoteReadRef | null;
  hostId?: string;
  projects: readonly ProjectSummary[];
  onRead: () => Promise<void>;
}

/** Each deliberate decision preserves the current files and ends one interrupted change. */
export function MemoryRecoveryPanel({ conflicts, readRef, hostId, projects, onRead }: Props): React.JSX.Element | null {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (conflicts.length === 0) return null;
  const keepCurrent = async (conflict: MemoryRecoveryConflict) => {
    if (!readRef || !conflict.resolution_token) return;
    setBusy(conflict.operation_id); setError(null);
    try {
      await resolveMemoryConflict({
        operation_id: conflict.operation_id,
        resolution_token: conflict.resolution_token,
        read_ref: readRef,
        ...(isRemoteHostId(hostId) ? { hostId } : {}),
      });
      await onRead();
    } catch (cause) {
      setError(memoryErrorMessage(cause, 'Read the current files again before resolving.'));
    } finally { setBusy(null); }
  };
  return (
    <SettingsGroup title="Review interrupted changes">
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <p className="type-caption text-muted-foreground">Review the affected copies before continuing. Keep current files cancels the interrupted change and preserves its earlier versions. Your draft stays available to reconcile and save separately.</p>
        {error && <SettingsError message={error} />}
        {conflicts.map((conflict) => (
          <div key={conflict.operation_id} className="flex flex-col gap-3 rounded-sm border border-border p-3">
            {conflict.targets.map((target, index) => (
              <div key={index} className="flex flex-col gap-2">
                <p className="type-caption text-foreground">{target.title} - {target.scope_kind === 'user_global' ? 'Across projects' : projectDisplayText(projects, target.scope_id) ?? 'Project'}</p>
                <p className="type-micro text-muted-foreground">Current file</p>
                {target.current_body === null ? <p className="type-caption text-muted-foreground">This copy is absent.</p> : <MemoryMarkdown>{target.current_body}</MemoryMarkdown>}
                <p className="type-micro text-muted-foreground">Interrupted change</p>
                {target.intended_body !== null ? <MemoryMarkdown>{target.intended_body}</MemoryMarkdown> : <p className="type-caption text-muted-foreground">{target.remove ? 'Remove this copy.' : 'Confirm the previous content.'}</p>}
                {target.preview_truncated && <p className="type-micro text-muted-foreground">Preview shortened. The complete file is preserved.</p>}
              </div>
            ))}
            {!conflict.resolution_token && <p className="type-caption text-muted-foreground">An affected memory is unavailable. Restore its checkout and readable files, then read it again.</p>}
            <div className="flex gap-2">
              <SettingsButton label="Keep current files" variant="secondary" disabled={busy !== null || !readRef || !conflict.resolution_token} busy={busy === conflict.operation_id} onClick={() => void keepCurrent(conflict)} />
              <SettingsButton label="Read current files again" variant="secondary" disabled={busy !== null} onClick={() => void onRead()} />
            </div>
          </div>
        ))}
      </div>
    </SettingsGroup>
  );
}
