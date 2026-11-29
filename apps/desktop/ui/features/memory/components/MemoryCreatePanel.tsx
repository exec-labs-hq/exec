import { useRef, useState } from 'react';
import { extractHostIdFromId, isRemoteHostId } from '../../../platform/tauri/hosts.js';
import { createMemory } from '../api/client.js';
import {
  CREATE_MEMORY_SUBMIT_LABEL,
  buildMemoryDraftPayload,
  createInitialMemoryDraft,
  formatMemoryWriteError,
  validateMemoryDraft,
  type MemoryFormDraft,
} from '../model/draft.js';
import type { MemoryRecord, ProjectSummary } from '../model/types.js';
import { useMemoryWriteIntent } from '../runtime/useMemoryWriteIntent.js';
import { SettingsError, SettingsGroup } from '../../settings/public.js';
import { MemoryEditForm } from './MemoryEditForm.js';

export interface MemoryCreatePanelProps {
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  projects: readonly ProjectSummary[];
  onCancel: () => void;
  onCreated: (memory: MemoryRecord) => Promise<void> | void;
}

export function MemoryCreatePanel({
  activeProjectId,
  activeProjectName,
  projects,
  onCancel,
  onCreated,
}: MemoryCreatePanelProps): React.JSX.Element {
  const operationId = useMemoryWriteIntent();
  const [personalHostId] = useState(() => extractHostIdFromId(activeProjectId));
  const savingRef = useRef(false);
  const [draft, setDraft] = useState<MemoryFormDraft>(() => createInitialMemoryDraft(activeProjectId));
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (savingRef.current) return;
    const validationError = validateMemoryDraft(draft);
    if (validationError) {
      setError(validationError);
      return;
    }
    let created: MemoryRecord;
    try {
      savingRef.current = true;
      setIsSaving(true);
      setError(null);
      const payload = buildMemoryDraftPayload(draft);
      created = await createMemory({
        ...payload,
        ...(payload.scope_kind === 'user_global' && isRemoteHostId(personalHostId) ? { hostId: personalHostId } : {}),
        operation_id: operationId(payload),
      });
    } catch (cause) {
      setError(formatMemoryWriteError(cause));
      return;
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
    try {
      await onCreated(created);
    } catch {
      // Post-create notifications must not surface as a failed save after the memory was created.
    }
  };

  return (
    <>
      {error && <SettingsError message={error} />}
      <SettingsGroup title="New memory" overflowVisible>
        <MemoryEditForm
          draft={draft}
          onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
          activeProjectId={activeProjectId}
          activeProjectName={activeProjectName}
          projects={projects}
          isSaving={isSaving}
          submitLabel={CREATE_MEMORY_SUBMIT_LABEL}
          onCancel={onCancel}
          onSave={() => void handleSave()}
        />
      </SettingsGroup>
    </>
  );
}
