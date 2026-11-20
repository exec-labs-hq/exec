import { useState } from 'react';
import { ArrowDownToLine, Brush, GitMerge, Keyboard, Trash2 } from 'lucide-react';
import type { Editor } from '@exec-studio/core/editor';
import { clearablePageLayers, drawingPageBackground, drawingPageBackgroundPatch } from '@exec-studio/core/sketch';
import { colorToCSS } from '@exec-studio/scene-graph/color';
import { Button } from '@astryxdesign/core/Button';
import { Modal } from '../../../../components/Modal.js';
import { PopoverMenuRow } from '../../../../components/menu/PopoverMenu.js';
import type { CanvasChromeProps } from '../../model/chrome.js';
import { exportPng } from '../../api/files.js';
import { useExportScope } from '../../runtime/export-scope.js';
import { useCanEdit, useLiveSession } from '../../runtime/useLiveSession.js';
import { CanvasColorPicker } from '../panels/CanvasColorPicker.js';
import { CanvasDrawingSearch } from './CanvasDrawingSearch.js';
import { CanvasInsertDrawing } from './CanvasInsertDrawing.js';

type PageAction = 'clear' | 'color' | 'help' | 'insert';
export function useCanvasPageActions(props: Pick<CanvasChromeProps, 'tab' | 'view' | 'onSettle'>) {
  const { view, tab } = props;
  const live = useLiveSession(tab);
  const getCanEdit = useCanEdit(tab);
  const scope = useExportScope();
  const [active, setActive] = useState<{ action: PageAction; pageId: string; editor: Editor } | null>(null);
  const [error, setError] = useState(false);
  const editor = view.editor;
  const pageId = editor?.state.currentPageId ?? '';
  const hasContent = Boolean(editor?.graph.getChildren(pageId).length);
  const start = (action: PageAction, closeMenu: () => void) => () => {
    closeMenu();
    if (editor && (action === 'help' || getCanEdit())) setActive({ action, pageId, editor });
  };
  const current = active?.editor === editor && active?.pageId === pageId ? active : null;
  const dismiss = () => setActive(null);
  const exportPage = (closeMenu: () => void) => () => {
    closeMenu();
    const session = live();
    if (!scope || !session?.isCurrent() || !hasContent) return;
    setError(false);
    void props.onSettle().then(() => {
      if (!session.isCurrent()) return;
      return scope.start('export_png', () => exportPng({ project_id: scope.projectId, page_id: pageId, scale: 2 }));
    }).catch(() => setError(true));
  };
  const renderRows = (closeMenu: () => void) => <>
    <PopoverMenuRow label="Insert diagram or link" icon={GitMerge} density="compact" disabled={!view.canEdit} onClick={start('insert', closeMenu)} />
    <PopoverMenuRow label="Page background" icon={Brush} density="compact" disabled={!view.canEdit} onClick={start('color', closeMenu)} />
    <PopoverMenuRow label="Export page as PNG" icon={ArrowDownToLine} density="compact" disabled={!scope || !hasContent || scope.status?.state === 'pending'} onClick={exportPage(closeMenu)} />
    <PopoverMenuRow label="Clear page" icon={Trash2} density="compact" disabled={!view.canEdit || !hasContent} onClick={start('clear', closeMenu)} />
    <PopoverMenuRow label="Drawing actions and shortcuts" icon={Keyboard} density="compact" onClick={start('help', closeMenu)} />
  </>;
  const actionDialog = current && <>
    {current.action === 'color' && <PageBackground editor={current.editor} pageId={pageId} onClose={dismiss} getCanEdit={getCanEdit} />}
    {current.action === 'insert' && <CanvasInsertDrawing editor={current.editor} pageId={pageId} onClose={dismiss} getCanEdit={getCanEdit} />}
    {current.action === 'help' && <CanvasDrawingSearch editor={current.editor} onClose={dismiss} getCanEdit={getCanEdit} />}
    {current.action === 'clear' && <Modal open title="Clear this page?" width={380} onClose={dismiss}
      footer={<div className="flex justify-end gap-2">
        <Button label="Cancel" variant="ghost" data-autofocus="true" onClick={dismiss} />
        <Button label="Clear page" variant="primary" onClick={() => {
          if (!getCanEdit()) return dismiss();
          current.editor.deleteNodes(clearablePageLayers(current.editor.graph, pageId));
          dismiss();
        }} />
      </div>}>
      <p className="type-caption text-muted-foreground">This removes unlocked layers on the current page. You can undo it.</p>
    </Modal>}
  </>;
  return { renderRows, actionDialog, exportError: error };
}

function PageBackground({ editor, pageId, onClose, getCanEdit }: {
  editor: Editor; pageId: string; onClose: () => void; getCanEdit: () => boolean;
}) {
  const [color, setColor] = useState(drawingPageBackground(editor.graph.getNode(pageId)) ?? editor.state.pageColor);
  const save = (value: typeof color | null) => {
    const page = editor.graph.getNode(pageId);
    if (page && !page.locked && getCanEdit()) {
      editor.updateNodeWithUndo(pageId, drawingPageBackgroundPatch(page, value), 'Change page background');
    }
    onClose();
  };
  return <Modal open title="Page background" width={320} onClose={onClose}
    footer={<Button label="Use theme background" variant="ghost" onClick={() => save(null)} />}>
    <div className="relative h-83 [&>section]:static [&>section]:w-full">
      <span aria-hidden className="mb-2 block h-4 rounded-sm border border-border" style={{ backgroundColor: colorToCSS(color) }} />
      <CanvasColorPicker color={color} onChange={setColor} onCommit={() => save(color)} onCancel={onClose} onInvalid={() => {}} />
    </div>
  </Modal>;
}
