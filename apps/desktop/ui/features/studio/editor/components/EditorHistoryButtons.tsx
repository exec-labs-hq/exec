import { Icon } from '@astryxdesign/core/Icon';
import { RedoGlyph, UndoGlyph } from '../../../../components/icons/index.js';
import type { StudioHistoryState } from '../../model/project-view.js';
import { ChromeButton } from '../../components/chrome/ChromeButton.js';

/**
 * Undo and Redo for the video's edit history, named after the step they would take ("Undo Trim clip"), so the
 * history that Cmd+Z already drives is visible. Disabled when there is nothing to step or the video is view only.
 */
export function EditorHistoryButtons({ history, canEdit, onUndo, onRedo }: {
  history: StudioHistoryState; canEdit: boolean; onUndo: () => void; onRedo: () => void;
}) {
  return (
    <div role="group" aria-label="History" className="flex shrink-0 items-center gap-0.5">
      <ChromeButton size="barIcon" aria-label="Undo" disabled={!canEdit || !history.canUndo} onClick={onUndo}
        tooltip={history.undoLabel ? `Undo ${history.undoLabel}` : 'Undo'}>
        <Icon icon={UndoGlyph} size="xsm" color="inherit" />
      </ChromeButton>
      <ChromeButton size="barIcon" aria-label="Redo" disabled={!canEdit || !history.canRedo} onClick={onRedo}
        tooltip={history.redoLabel ? `Redo ${history.redoLabel}` : 'Redo'}>
        <Icon icon={RedoGlyph} size="xsm" color="inherit" />
      </ChromeButton>
    </div>
  );
}
