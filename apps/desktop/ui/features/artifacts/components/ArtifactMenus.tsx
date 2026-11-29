import { ChevronDown, FileCode2, FolderOpen, History, Printer } from 'lucide-react';
import { PopoverMenu, PopoverMenuRow } from '../../../components/menu/PopoverMenu.js';
import { CopyGlyph, EditGlyph, FolderGlyph, RefreshGlyph } from '../../../components/icons/index.js';
import { formatHostDisplayPath, isRemoteQualifiedPath } from '../../../entities/ssh-host/public.js';
import { useAnchoredMenu } from '../runtime/useAnchoredMenu.js';
import type { ArtifactVersionEntry } from '../model/contracts.js';
import { isHistoricalVersion } from '../model/versions.js';
import { ToolButton } from './ToolButton.js';

const MENU_WIDTH = 240;

interface VersionsMenuProps {
  versions: readonly ArtifactVersionEntry[];
  activeVersionId: string | null;
  tabVersionId: string | null;
  onSelect: (versionId: string | null) => void;
}

/** The version switcher: `v3 - Latest`, listing newest first. Selecting the newest returns to live. */
export function VersionsMenu({ versions, activeVersionId, tabVersionId, onSelect }: VersionsMenuProps): React.JSX.Element | null {
  const menu = useAnchoredMenu();
  if (versions.length === 0) return null;
  const past = isHistoricalVersion(tabVersionId, versions);
  const newestId = versions[versions.length - 1]?.id;
  const shown = tabVersionId ?? activeVersionId ?? newestId;
  return (
    <>
      <button
        ref={menu.trigger}
        type="button"
        aria-label="Version history"
        aria-haspopup="menu"
        aria-expanded={!!menu.target}
        onClick={menu.toggle}
        className={`inline-flex h-7 items-center gap-1 rounded-sm px-2 type-micro transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ${
          past ? 'bg-muted text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground'
        }`}
      >
        <span>{shown} - {past ? 'Past' : 'Latest'}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <PopoverMenu target={menu.target} width={MENU_WIDTH} ariaLabel="Artifact versions" trigger={() => menu.trigger.current} onDismiss={menu.close}>
        {[...versions].reverse().map((version) => {
          const isNewest = version.id === newestId;
          return (
            <PopoverMenuRow
              key={version.id}
              density="compact"
              icon={History}
              label={version.summary[0] ?? 'Updated artifact'}
              trailing={isNewest ? 'Latest' : version.id}
              active={isNewest ? !past : tabVersionId === version.id}
              onClick={() => {
                menu.close();
                onSelect(isNewest ? null : version.id);
              }}
            />
          );
        })}
      </PopoverMenu>
    </>
  );
}

interface FilesMenuProps {
  files: readonly string[];
  selectedFile: string | null;
  onInspect: (path: string | null) => void;
}

/** Lists the artifact's source files; choosing one opens the read-only source view. */
export function FilesMenu({ files, selectedFile, onInspect }: FilesMenuProps): React.JSX.Element | null {
  const menu = useAnchoredMenu();
  if (files.length === 0) return null;
  return (
    <>
      <ToolButton ref={menu.trigger} label="Source files" hasMenu expanded={!!menu.target} pressed={selectedFile !== null} onClick={menu.toggle}>
        <FileCode2 size={14} aria-hidden="true" />
      </ToolButton>
      <PopoverMenu target={menu.target} width={MENU_WIDTH} ariaLabel="Artifact source files" trigger={() => menu.trigger.current} onDismiss={menu.close}>
        {files.map((file) => (
          <PopoverMenuRow
            key={file}
            density="compact"
            icon={FileCode2}
            label={formatHostDisplayPath(file)}
            active={selectedFile === file}
            onClick={() => {
              menu.close();
              onInspect(selectedFile === file ? null : file);
            }}
          />
        ))}
      </PopoverMenu>
    </>
  );
}

interface ActionsMenuProps {
  hasContent: boolean;
  /** A draft lives in Exec's own storage until it is saved, so it has no project folder to show or copy. */
  isDraft: boolean;
  /** Native granted view-only access: Rename and Duplicate are not offered. */
  readOnly?: boolean;
  folderPath?: string | null;
  isRemote?: boolean;
  onRename: () => void;
  onOpenPicker?: () => void;
  onDuplicate?: () => void;
  onReveal: () => void;
  onReload: () => void;
  onPrint: () => void;
  onCopyPath: () => void;
}

/** The chip's chevron menu: what you do with the artifact itself, as opposed to what it shows. */
export function ActionsMenu(props: ActionsMenuProps): React.JSX.Element {
  const menu = useAnchoredMenu();
  const remote = Boolean(props.isRemote || isRemoteQualifiedPath(props.folderPath));
  const run = (action: () => void) => () => {
    menu.close();
    action();
  };
  return (
    <>
      <ToolButton ref={menu.trigger} label="Artifact actions" hasMenu expanded={!!menu.target} onClick={menu.toggle}>
        <ChevronDown size={14} aria-hidden="true" />
      </ToolButton>
      <PopoverMenu target={menu.target} width={MENU_WIDTH} ariaLabel="Artifact actions" trigger={() => menu.trigger.current} onDismiss={menu.close}>
        {!props.readOnly && <PopoverMenuRow density="compact" icon={EditGlyph} label="Rename" onClick={run(props.onRename)} />}
        {props.onOpenPicker && (
          <PopoverMenuRow density="compact" icon={FolderOpen} label="Open artifact" onClick={run(props.onOpenPicker)} />
        )}
        {props.onDuplicate && !props.readOnly && (
          <PopoverMenuRow density="compact" icon={CopyGlyph} label="Duplicate artifact" disabled={!props.hasContent} onClick={run(props.onDuplicate)} />
        )}
        {!remote && (
          <PopoverMenuRow density="compact" icon={FolderGlyph} label="Show in Finder" disabled={props.isDraft} onClick={run(props.onReveal)} />
        )}
        <PopoverMenuRow density="compact" icon={CopyGlyph} label="Copy path" disabled={props.isDraft} onClick={run(props.onCopyPath)} />
        <PopoverMenuRow density="compact" icon={RefreshGlyph} label="Reload" onClick={run(props.onReload)} />
        <PopoverMenuRow density="compact" icon={Printer} label="Print or save as PDF" disabled={!props.hasContent} onClick={run(props.onPrint)} />
      </PopoverMenu>
    </>
  );
}
