import { useEffect, useState } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { showErrorToast } from '../../../components/toast.js';
import { LOCAL_HOST_ID, formatHostDisplayPath, isRemoteHostId, useSshHosts } from '../../../entities/ssh-host/public.js';
import type { ScaffoldTemplate } from '../../../entities/workspace/model/scaffold.js';
import { RemoteFolderBrowserModal, RunOnSelector } from '../../hosts/public.js';
import { SettingsButton, SettingsField, SettingsInput, SettingsSegmented } from '../../settings/public.js';
import { pickFolder } from '../../../platform/tauri/projects/picker.js';
import { listProjects } from '../api/client.js';
import { createOrOpenMemoryProject, type MemoryNewProjectMode } from '../api/projects.js';
import type { ProjectSummary } from '../model/types.js';

export interface MemoryNewProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectSummary) => void;
}

const MODE_OPTIONS: ReadonlyArray<{ value: MemoryNewProjectMode; label: string }> = [
  { value: 'create', label: 'Create' },
  { value: 'clone', label: 'Clone' },
  { value: 'open', label: 'Open' },
];

const TEMPLATE_OPTIONS: ReadonlyArray<{ value: ScaffoldTemplate; label: string }> = [
  { value: 'empty', label: 'Empty repository' },
  { value: 'nextjs', label: 'Next.js' },
  { value: 'fastapi', label: 'FastAPI' },
];

export function MemoryNewProjectModal({
  open,
  onClose,
  onCreated,
}: MemoryNewProjectModalProps): React.JSX.Element | null {
  const { hostById } = useSshHosts();
  const [mode, setMode] = useState<MemoryNewProjectMode>('create');
  const [hostId, setHostId] = useState<string>(LOCAL_HOST_ID);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<ScaffoldTemplate>('empty');
  const [url, setUrl] = useState('');
  const [location, setLocation] = useState('');
  const [browseOpen, setBrowseOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy(false);
  }, [open]);

  const handleHostChange = (nextHostId: string): void => {
    setHostId(nextHostId);
    setError(null);
    const nextHost = hostById(nextHostId);
    setLocation(nextHost?.defaultProjectsDir ? formatHostDisplayPath(nextHost.defaultProjectsDir) : '');
  };

  const handleBrowse = async (): Promise<void> => {
    if (isRemoteHostId(hostId)) {
      setBrowseOpen(true);
      return;
    }
    try {
      const picked = await pickFolder(
        mode === 'open' ? 'Choose repository folder' : 'Choose parent folder',
      );
      if (picked) setLocation(picked);
    } catch {
      showErrorToast("Couldn't open folder picker. Try again.", 'memory:pick-folder');
    }
  };

  const validate = (): string | null => {
    if (mode === 'create' && !name.trim()) return 'Enter a project name.';
    if (mode === 'clone' && !url.trim()) return 'Enter a Git repository URL.';
    if (!location.trim()) {
      return mode === 'open' ? 'Choose a repository folder.' : 'Choose a destination folder.';
    }
    return null;
  };

  const handleSubmit = async (): Promise<void> => {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createOrOpenMemoryProject(
        { mode, hostId, name, template, url, location },
        listProjects,
      );
      onCreated(created);
      onClose();
    } catch {
      const message = mode === 'create'
        ? "Couldn't create the project. Check the folder and try again."
        : mode === 'clone'
          ? "Couldn't clone the repository. Check the URL and destination folder."
          : "Couldn't open that repository folder. Try again.";
      setError(message);
      showErrorToast(message, 'memory:new-project');
    } finally {
      setBusy(false);
    }
  };

  const submitLabel = mode === 'create' ? 'Create project' : mode === 'clone' ? 'Clone project' : 'Open project';
  return (
    <>
      <Modal
        open={open}
        title="New project"
        subtitle="Create, clone, or open a repository on This Mac or an SSH host."
        width={520}
        busy={busy}
        purpose="form"
        onClose={() => { if (!busy) onClose(); }}
        onSubmit={() => void handleSubmit()}
        footer={(
          <div className="flex items-center justify-end gap-2">
            <SettingsButton label="Cancel" variant="secondary" disabled={busy} onClick={onClose} />
            <SettingsButton label={submitLabel} variant="primary" busy={busy} onClick={() => void handleSubmit()} />
          </div>
        )}
      >
        <div className="flex flex-col divide-y divide-border rounded-card border border-border bg-card/40">
          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <span className="type-caption font-medium text-foreground">Action</span>
            <SettingsSegmented
              ariaLabel="Project action"
              value={mode}
              options={MODE_OPTIONS}
              onChange={(next) => { setMode(next); setError(null); }}
            />
          </div>
          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <span className="type-caption font-medium text-foreground">Run on</span>
            <div className="w-60">
              <RunOnSelector value={hostId} onChange={handleHostChange} disabled={busy} allowConnectNew label="Run on" />
            </div>
          </div>
          {mode === 'create' && (
            <>
              <SettingsField id="memory-new-project-name" label="Project name">
                <SettingsInput id="memory-new-project-name" value={name} onChange={setName} placeholder="my-service" disabled={busy} />
              </SettingsField>
              <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <label htmlFor="memory-new-project-template" className="type-caption font-medium text-foreground">
                  Template
                </label>
                <select
                  id="memory-new-project-template"
                  value={template}
                  disabled={busy}
                  onChange={(event) => setTemplate(event.target.value as ScaffoldTemplate)}
                  className="h-8 rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {TEMPLATE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
            </>
          )}
          {mode === 'clone' && (
            <SettingsField id="memory-new-project-url" label="Repository URL">
              <SettingsInput id="memory-new-project-url" value={url} onChange={setUrl} placeholder="https://github.com/org/repository.git" disabled={busy} />
            </SettingsField>
          )}
          <SettingsField
            id="memory-new-project-location"
            label={mode === 'open' ? 'Repository folder' : 'Parent folder'}
          >
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <SettingsInput
                  id="memory-new-project-location"
                  value={location}
                  onChange={setLocation}
                  placeholder={isRemoteHostId(hostId) ? '/home/ubuntu/projects' : '/Users/you/code'}
                  disabled={busy}
                />
              </div>
              <SettingsButton label="Browse" variant="secondary" disabled={busy} onClick={() => void handleBrowse()} />
            </div>
          </SettingsField>
        </div>
        {error && (
          <div className="mt-3">
            <ErrorNotice title={error} />
          </div>
        )}
      </Modal>
      {isRemoteHostId(hostId) && (
        <RemoteFolderBrowserModal
          open={browseOpen}
          hostId={hostId}
          initialPath={location || undefined}
          title={mode === 'open' ? 'Choose repository folder' : 'Choose parent folder'}
          onClose={() => setBrowseOpen(false)}
          onSelect={(selectedPath) => {
            setLocation(formatHostDisplayPath(selectedPath));
            setBrowseOpen(false);
          }}
        />
      )}
    </>
  );
}
