import { Icon } from '@astryxdesign/core/Icon';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from '../../../components/Modal.js';
import {
  BackGlyph,
  FolderGlyph,
  HomeGlyph,
  RepoGlyph,
} from '../../../components/icons/index.js';
import {
  formatHostDisplayPath,
  isRemoteHostId,
  toVirtualRemotePath,
  useSshHosts,
  type HostBrowseEntry,
} from '../../../entities/ssh-host/public.js';
import { browseHostDirectory } from '../../../platform/tauri/hosts.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsInput,
  SettingsStatus,
} from '../../settings/primitives/public.js';
import { resolveHostId } from '../model/presentation.js';
import { hostActionErrorMessage } from '../model/validation.js';

export interface RemoteFolderBrowserModalProps {
  open: boolean;
  hostId: string;
  initialPath?: string;
  title?: string;
  onClose: () => void;
  onSelect: (virtualOrRemotePath: string) => void;
}

export function RemoteFolderBrowserModal({
  open,
  hostId,
  initialPath,
  title,
  onClose,
  onSelect,
}: RemoteFolderBrowserModalProps): React.JSX.Element | null {
  const { hostById } = useSshHosts();
  const effectiveHostId = resolveHostId(hostId);
  const remoteHost = isRemoteHostId(effectiveHostId) ? hostById(effectiveHostId) : null;
  const hostDisplay = remoteHost?.label ?? (isRemoteHostId(effectiveHostId) ? 'SSH host' : 'This Mac');

  const [currentPath, setCurrentPath] = useState('');
  const [manualPath, setManualPath] = useState('');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [homePath, setHomePath] = useState('');
  const [entries, setEntries] = useState<readonly HostBrowseEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const epochRef = useRef(0);

  const loadDirectory = useCallback(
    async (targetPath?: string) => {
      const epoch = ++epochRef.current;
      setLoading(true);
      setError(null);
      try {
        const cleaned = targetPath?.trim() ? formatHostDisplayPath(targetPath.trim()) : undefined;
        const result = await browseHostDirectory(effectiveHostId, cleaned);
        if (epoch !== epochRef.current) return;
        setCurrentPath(result.path);
        setManualPath(result.path);
        setParentPath(result.parentPath);
        setHomePath(result.homePath);
        setEntries(result.entries.filter((entry) => entry.isDir));
      } catch (failure) {
        if (epoch !== epochRef.current) return;
        setError(hostActionErrorMessage(failure, 'Could not open that folder on the host.'));
      } finally {
        if (epoch === epochRef.current) setLoading(false);
      }
    },
    [effectiveHostId],
  );

  useEffect(() => {
    if (!open) {
      epochRef.current += 1;
      setLoading(false);
      return;
    }
    const startPath = initialPath ? formatHostDisplayPath(initialPath) : undefined;
    setManualPath(startPath ?? '');
    void loadDirectory(startPath);
    return () => {
      epochRef.current += 1;
    };
  }, [open, initialPath, loadDirectory]);

  const handleChoose = (): void => {
    const rawTarget = (manualPath.trim() || currentPath).trim();
    if (!rawTarget) {
      setError('Choose or enter a folder path.');
      return;
    }
    const cleanPath = formatHostDisplayPath(rawTarget);
    const resolved = isRemoteHostId(effectiveHostId)
      ? toVirtualRemotePath(effectiveHostId, cleanPath)
      : cleanPath;
    onSelect(resolved);
    onClose();
  };

  if (!open) return null;

  return (
    <Modal
      open={open}
      title={title ?? `Choose folder on ${hostDisplay}`}
      subtitle={`Browse directories on ${hostDisplay} or enter a path directly.`}
      onClose={onClose}
      onSubmit={handleChoose}
      busy={loading}
      purpose="form"
      width={580}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="truncate font-mono type-hint normal-case tracking-normal text-muted-foreground">
            {currentPath || manualPath}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <SettingsButton label="Cancel" onClick={onClose} />
            <SettingsButton
              label="Choose folder"
              variant="primary"
              disabled={!manualPath.trim() && !currentPath}
              onClick={handleChoose}
            />
          </div>
        </div>
      }
    >
      {error && <SettingsError title="Folder browser" message={error} onDismiss={() => setError(null)} />}

      <div className="space-y-3">
        <div className="flex items-center gap-1.5">
          <SettingsButton
            label="Up"
            icon={BackGlyph}
            disabled={!parentPath || loading}
            onClick={() => {
              if (parentPath) void loadDirectory(parentPath);
            }}
          />
          <SettingsButton
            label="Home"
            icon={HomeGlyph}
            disabled={!homePath || loading}
            onClick={() => {
              if (homePath) void loadDirectory(homePath);
            }}
          />
          <div className="min-w-0 flex-1">
            <SettingsInput
              id="remote-folder-path"
              ariaLabel="Folder path"
              mono
              value={manualPath}
              onChange={setManualPath}
              placeholder="/home/ubuntu/projects"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.metaKey) {
                  event.preventDefault();
                  void loadDirectory(manualPath);
                }
              }}
            />
          </div>
          <SettingsButton
            label="Open"
            busy={loading}
            disabled={!manualPath.trim()}
            onClick={() => void loadDirectory(manualPath)}
          />
        </div>

        <div
          role="listbox"
          aria-label="Folders"
          className="max-h-72 overflow-y-auto rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows"
        >
          {entries.length === 0 ? (
            <SettingsEmpty
              title={loading ? 'Loading folders...' : 'No subfolders here'}
              description="Choose this folder directly or go up to browse parent directories."
            />
          ) : (
            entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                role="option"
                aria-selected={manualPath === entry.path}
                onClick={() => void loadDirectory(entry.path)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-1 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 items-center gap-2 truncate">
                  <span className="shrink-0 text-muted-foreground">
                    <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                  </span>
                  <span className="truncate font-medium">{entry.name}</span>
                </span>
                {entry.isGitRepo && (
                  <SettingsStatus label="Git repo" tone="success" icon={RepoGlyph} />
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}
