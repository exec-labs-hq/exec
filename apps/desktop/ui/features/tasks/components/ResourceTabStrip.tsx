import type { ResourceCreateActions } from '../../../components/menu/ResourceCreateRows.js';
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useRef, useState } from 'react';

import { TaskResourceCreateMenu } from './TaskResourceCreateMenu.js';
import { IconAction } from '../../../components/IconAction.js';
import { showErrorToast } from '../../../components/toast.js';
import { usePendingCanvasTitles } from '../../studio/public.js';
import { WorkspaceTabItem, WorkspaceTabListFrame, WorkspaceTabStripFrame, WorkspaceTabStripIcon, loadIconManifest, type IconManifest } from '../../workspace/tabs/public.js';
import { PopoverMenu, PopoverMenuRow } from '../../../components/menu/PopoverMenu.js';
import {
  ArtifactsGlyph, BrowserGlyph, CanvasGlyph, ChevronDownGlyph, ChevronLeftGlyph, DocumentGlyph, FileGlyph, XGlyph,
} from '../../../components/icons/index.js';
import { browserDetach } from '../../../platform/tauri/browser.js';
import { RESOURCE_KIND_LABEL, resourceTabLabel } from '../model/resource-panel-copy.js';
import { isDirtyTab } from '../model/resource-panel-dirty.js';
import type { PanelEntry } from '../model/resource-panel-types.js';

const KIND_ICON = { file: FileGlyph, document: DocumentGlyph, artifact: ArtifactsGlyph, canvas: CanvasGlyph, browser: BrowserGlyph };

/**
 * The viewer's one compact top row, styled like the workspace tab strip: a Back to chat control when the
 * viewer replaces the chat, one tab per resource, All for tabs that scroll out of view, and a viewer close.
 */
export function ResourceTabStrip({ entries: resources, activeKey, mode, onSelect, onClose, onHide, getDetach, createActions }: {
  entries: readonly PanelEntry[];
  activeKey: string | null;
  mode: 'docked' | 'replace';
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  /** Opens a resource in its own window; undefined when it cannot. */
  getDetach?: (entry: PanelEntry) => (() => void) | undefined;
  createActions?: ResourceCreateActions;
  /** Leaves the viewer for the sidebar. Never closes a resource. */
  onHide: () => void;
}): React.JSX.Element {
  const pendingTitles = usePendingCanvasTitles();
  const entries = pendingTitles.size ? resources.map((entry) => {
    const pending = entry.tab?.kind === 'canvas' ? pendingTitles.get(entry.tab.id) : undefined;
    return pending ? { ...entry, title: pending.title } : entry;
  }) : resources;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const containers = useRef(new Map<string, HTMLDivElement>());
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [manifest, setManifest] = useState<IconManifest | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadIconManifest().then((loaded) => { if (!cancelled) setManifest(loaded); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { if (activeKey) containers.current.get(activeKey)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [activeKey]);
  // Roving focus like the workspace strip: arrows, Home and End select and focus the neighbouring tab.
  const moveFocus = (event: React.KeyboardEvent, index: number): void => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % entries.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + entries.length) % entries.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = entries.length - 1;
    const entry = next === null ? undefined : entries[next];
    if (!entry) return;
    event.preventDefault();
    onSelect(entry.key);
    buttons.current.get(entry.key)?.focus();
  };
  const titles = new Map<string, number>();
  for (const entry of entries) titles.set(entry.title, (titles.get(entry.title) ?? 0) + 1);

  return (
    <WorkspaceTabStripFrame>
      {mode === 'replace' && <IconAction label="Back to chat" icon={ChevronLeftGlyph} onClick={onHide} />}
      <WorkspaceTabListFrame label="Open resources">
        {entries.map((entry, index) => (
          <WorkspaceTabItem
            key={entry.key}
            title={entry.title}
            active={entry.key === activeKey}
            ariaLabel={resourceTabLabel(entry)}
            icon={entry.tab
              ? <WorkspaceTabStripIcon tab={entry.tab} manifest={manifest} />
              : <Icon icon={KIND_ICON[entry.kind]} size="sm" color="inherit" />}
            dirty={isDirtyTab(entry.tab)}
            containerRef={(node) => { if (node) containers.current.set(entry.key, node); else containers.current.delete(entry.key); }}
            buttonRef={(node) => { if (node) buttons.current.set(entry.key, node); else buttons.current.delete(entry.key); }}
            onActivate={() => onSelect(entry.key)}
            onKeyDown={(event) => moveFocus(event, index)}
            onClose={() => onClose(entry.key)}
            onDetach={getDetach?.(entry) ?? browserDetachFor(entry)}
          />
        ))}
      </WorkspaceTabListFrame>
      {entries.length > 1 && (
        <>
          <button ref={trigger} type="button" aria-label="All resources" aria-haspopup="menu" aria-expanded={menu !== null}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu(menu ? null : { x: rect.right - 240, y: rect.bottom + 4 });
            }}
            className="flex h-7 shrink-0 items-center gap-1 rounded-sm px-2 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">
            All <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
          </button>
          <PopoverMenu target={menu} width={240} ariaLabel="All resources" trigger={() => trigger.current} onDismiss={() => setMenu(null)}>
            {entries.map((entry) => (
              <PopoverMenuRow key={entry.key} icon={KIND_ICON[entry.kind]} label={entry.title} active={entry.key === activeKey}
                density="compact" trailing={(titles.get(entry.title) ?? 0) > 1 ? RESOURCE_KIND_LABEL[entry.kind] : undefined}
                onClick={() => { setMenu(null); onSelect(entry.key); }} />
            ))}
          </PopoverMenu>
        </>
      )}
      {createActions && <TaskResourceCreateMenu actions={createActions} />}
      {mode === 'docked' && <IconAction label="Close viewer" icon={XGlyph} onClick={onHide} />}
    </WorkspaceTabStripFrame>
  );
}

/** A browser page leaves through its native window; every other kind comes from the panel's lifecycle. */
function browserDetachFor(entry: PanelEntry): (() => void) | undefined {
  const tab = entry.tab;
  if (!tab || entry.status !== 'ready' || tab.kind !== 'browser' || tab.detached) return undefined;
  return () => {
    void browserDetach(tab.webviewLabel, tab.url).catch(() => {
      showErrorToast("Couldn't move tab to a separate window. Try again.", 'task:detach');
    });
  };
}
