import { useContext, useEffect, useRef, type RefObject } from 'react';
import type { EditorViewProps } from '../../model/contracts.js';
import type { StudioProjectView } from '../../model/project-view.js';
import { dispatchProjectShortcut } from '../../runtime/project-shortcuts.js';
import { StudioWorkspaceContext } from '../../runtime/workspace-context.js';
import { flushPendingInspectorEdits } from '../../timeline/video-dock-public.js';

const TEXT_TARGET = 'input,textarea,select,[role="textbox"],[contenteditable]:not([contenteditable="false"])';

/**
 * The editor's window-level shortcuts: Save for an unsaved project, Undo and Redo. Playback and cutting keys
 * belong to the timeline itself, which handles them while it has focus.
 */
export function useEditorShortcuts(args: {
  pane: RefObject<HTMLElement | null>;
  props: Pick<EditorViewProps, 'tab' | 'isFocused' | 'isVisible'>;
  view: StudioProjectView;
  editable: () => boolean;
  enabled: boolean;
}): void {
  const workspace = useContext(StudioWorkspaceContext);
  const latest = useRef({ ...args, workspace });
  latest.current = { ...args, workspace };
  useEffect(() => {
    if (!args.enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const { props, view, editable, workspace: owner } = latest.current;
      const target = event.target;
      if (!view.editor || props.isVisible === false || !props.isFocused() || event.defaultPrevented || event.isComposing) return;
      if ((args.pane.current?.ownerDocument ?? document).querySelector('dialog[open], [aria-modal="true"]') !== null) return;
      const isSave = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's';
      if (!isSave && target && 'closest' in target && (target as HTMLElement).closest(TEXT_TARGET)) return;
      if (isSave) flushPendingInspectorEdits();
      dispatchProjectShortcut(event, {
        editor: view.editor, tab: props.tab, canEdit: editable(), publishNamed: owner?.publishNamed,
      });
    };
    const owner = args.pane.current?.ownerDocument.defaultView;
    owner?.addEventListener('keydown', onKeyDown);
    return () => owner?.removeEventListener('keydown', onKeyDown);
  }, [args.pane, args.enabled]);
}
