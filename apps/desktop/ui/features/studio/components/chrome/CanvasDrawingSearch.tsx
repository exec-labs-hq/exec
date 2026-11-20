import { useState } from 'react';
import type { Editor, Tool } from '@exec-studio/core/editor';
import { Modal } from '../../../../components/Modal.js';
import { ChromeButton } from './ChromeButton.js';

const actions: Array<{ label: string; key: string; tool: Tool }> = [
  { label: 'Select', key: 'V', tool: 'SELECT' },
  { label: 'Pan', key: 'H', tool: 'HAND' },
  { label: 'Freehand', key: 'D', tool: 'DRAW' },
  { label: 'Arrow', key: 'A', tool: 'ARROW' },
  { label: 'Eraser', key: 'E', tool: 'ERASER' },
  { label: 'Frame', key: 'F', tool: 'FRAME' },
  { label: 'Rectangle', key: 'R', tool: 'RECTANGLE' },
  { label: 'Ellipse', key: 'O', tool: 'ELLIPSE' },
  { label: 'Line', key: 'L', tool: 'LINE' },
  { label: 'Pen', key: 'P', tool: 'PEN' },
  { label: 'Text', key: 'T', tool: 'TEXT' },
  { label: 'Diamond', key: '', tool: 'DIAMOND' },
  { label: 'Laser pointer', key: '', tool: 'LASER' },
];

export function CanvasDrawingSearch({ editor, onClose, getCanEdit }: {
  editor: Editor; onClose: () => void; getCanEdit: () => boolean;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const matches = actions.filter(action => action.label.toLowerCase().includes(query));
  const available = (tool: Tool) => tool === 'SELECT' || tool === 'HAND' || getCanEdit();
  const choose = (tool: Tool) => {
    if (!available(tool)) return;
    editor.setTool(tool);
    onClose();
  };
  return <Modal open title="Drawing actions" width={360} onClose={onClose} onSubmit={() => {
    const first = matches.find(action => available(action.tool));
    if (first) choose(first.tool);
  }}>
    <input aria-label="Search drawing actions" data-autofocus="true" type="search" placeholder="Find a tool"
      value={search} onChange={event => setSearch(event.currentTarget.value)}
      className="mb-2 w-full rounded-sm border border-border bg-muted px-2.5 py-2 type-caption outline-none focus-visible:ring-1 focus-visible:ring-ring" />
    <div role="group" aria-label="Matching tools" className="max-h-72 overflow-y-auto">
      {matches.map(action => <ChromeButton key={action.tool} className="w-full justify-between"
        onClick={() => choose(action.tool)} disabled={!available(action.tool)}>
        {action.label}{action.key && <kbd className="rounded-sm border border-border px-1.5 type-hint">{action.key}</kbd>}
      </ChromeButton>)}
      {!matches.length && <p className="p-2 type-caption text-muted-foreground">No matching tools.</p>}
    </div>
  </Modal>;
}
