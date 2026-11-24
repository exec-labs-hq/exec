import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import type { Editor } from '@exec-studio/core/editor';
import { drawingLinkPatch, parseDrawingLink } from '@exec-studio/core/sketch';
import { colorToFill } from '@exec-studio/scene-graph/color';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { Modal } from '../../../../components/Modal.js';
import { ModeToggle } from '../../../../components/ModeToggle.js';
import { GitMerge, Link2 } from 'lucide-react';
import { canvasAuthoringColors, type CanvasAuthoringColors } from '../../runtime/canvas-authoring-colors.js';
import { insertCanvasMermaid, prepareCanvasMermaid } from '../../runtime/canvas-mermaid.js';

function insertLink(editor: Editor, pageId: string, url: URL, x: number, y: number, colors: CanvasAuthoringColors) {
  editor.undo.runBatch('Insert link card', () => {
    const card = editor.createShape('FRAME', x, y, 264, 72, pageId, url.hostname);
    editor.updateNodeWithUndo(card, { ...drawingLinkPatch(editor.graph.getNode(card)!, url), cornerRadius: 10, fills: [colorToFill(colors.fill)] });
    const name = editor.createShape('TEXT', 14, 12, 236, 22, card, 'Website');
    editor.updateNodeWithUndo(name, {
      text: url.hostname, textAutoResize: 'NONE', fontSize: 15, fills: [colorToFill(colors.label)],
    });
    const description = editor.createShape('TEXT', 14, 41, 236, 16, card, 'Link');
    editor.updateNodeWithUndo(description, {
      text: url.pathname === '/' ? url.protocol + '//' + url.host : url.pathname.slice(0, 160),
      textAutoResize: 'NONE', fontSize: 12, fills: [colorToFill(colors.muted)],
    });
    editor.select([card]);
  });
}

interface Props {
  editor: Editor;
  pageId: string;
  onClose: () => void;
  getCanEdit: () => boolean;
}

export function CanvasInsertDrawing({ editor, pageId, onClose, getCanEdit }: Props) {
  const [mode, setMode] = useState<'mermaid' | 'url'>('mermaid');
  const [script, setScript] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => () => operation.current?.abort(), [editor, pageId]);
  const close = () => {
    operation.current?.abort();
    onClose();
  };
  const insert = async () => {
    if (operation.current || !getCanEdit()) return;
    const graph = editor.graph;
    const controller = new AbortController();
    operation.current = controller;
    const valid = () => !controller.signal.aborted && editor.graph === graph && editor.state.currentPageId === pageId
      && !graph.getNode(pageId)?.locked && getCanEdit();
    const origin = editor.viewportCenter();
    const colors = canvasAuthoringColors(holder.current);
    setBusy(true);
    setError(null);
    try {
      if (mode === 'url') {
        const url = parseDrawingLink(address);
        if (!url) { setError('Enter a web address starting with https:// or http://.'); return; }
        if (valid()) insertLink(editor, pageId, url, origin.x - 132, origin.y - 36, colors);
      } else {
        let draft: Awaited<ReturnType<typeof prepareCanvasMermaid>>;
        try { draft = await prepareCanvasMermaid(script, colors); }
        catch {
          if (!controller.signal.aborted) setError('This Mermaid diagram could not be read. Check the syntax and size.');
          return;
        }
        if (valid()) insertCanvasMermaid(editor, pageId, draft, origin, colors);
      }
      if (valid()) onClose();
    } catch {
      if (!controller.signal.aborted) setError('This could not be inserted. Try again.');
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null;
        setBusy(false);
      }
    }
  };
  const control = 'w-full rounded-sm border border-border bg-muted p-2.5 type-caption text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring';
  return <Modal open title="Insert into Canvas" width={460} purpose="form" onClose={close} onSubmit={() => void insert()} busy={busy}
    footer={<div className="flex items-center justify-end gap-2">
      <Button label="Cancel" variant="ghost" onClick={close} />
      <Button label={mode === 'mermaid' ? 'Insert diagram' : 'Insert link card'} variant="primary" type="submit"
        isDisabled={busy || !(mode === 'mermaid' ? script : address).trim()} />
    </div>}>
    <div ref={holder}>
      <ModeToggle ariaLabel="Content type" showLabels className="mb-3 w-auto" value={mode} onChange={value => { setMode(value); setError(null); }}
        items={[{ value: 'mermaid', label: 'Mermaid', glyph: GitMerge }, { value: 'url', label: 'Web link', glyph: Link2 }]} />
      {mode === 'mermaid'
        ? <textarea aria-label="Mermaid source" data-autofocus="true" rows={7} maxLength={12_000}
            placeholder={'flowchart LR\n  Idea --> Draft\n  Draft --> Review'} value={script}
            className={`${control} resize-y font-mono`} onChange={event => setScript(event.currentTarget.value)} />
        : <input aria-label="Website URL" type="url" maxLength={2048} placeholder="https://example.com" value={address}
            className={control} onChange={event => setAddress(event.currentTarget.value)} />}
      {error && <ErrorNotice title={error} onDismiss={() => setError(null)} />}
    </div>
  </Modal>;
}
