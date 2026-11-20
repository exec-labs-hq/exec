import type { Editor } from '@exec-studio/core/editor';
import { sketchBindingPatch, sketchBindings } from '@exec-studio/core/sketch';
import { ChromeButton } from '../chrome/ChromeButton.js';
import { SectionTitle } from './SectionTitle.js';

export function InspectorConnections({ editor, id, getCanEdit }: {
  editor: Editor; id: string; getCanEdit: () => boolean;
}) {
  const node = editor.graph.getNode(id);
  const bindings = node && sketchBindings(node);
  if (!bindings?.start && !bindings?.end) return null;
  const detach = (side: 'start' | 'end') => {
    const current = editor.graph.getNode(id);
    const live = current && sketchBindings(current);
    if (!current || !live?.[side] || !getCanEdit() || current.locked) return;
    editor.updateNodeWithUndo(id, sketchBindingPatch(current, { ...live, [side]: null }, current.strokeCap), 'Detach connector');
  };
  return <section className="space-y-2 border-t border-border p-3">
    <SectionTitle>Connections</SectionTitle>
    {(['start', 'end'] as const).map(side => {
      const targetId = bindings[side];
      if (!targetId) return null;
      const target = editor.graph.getNode(targetId);
      return <div key={side} className="flex items-center gap-2 type-caption">
        <span className="min-w-0 flex-1 truncate">{side === 'start' ? 'Start' : 'End'} · {target?.name ?? 'Layer removed'}</span>
        <ChromeButton size="barText" aria-label={`Detach ${side}`} tooltip={`Detach ${side}`}
          disabled={!getCanEdit() || node?.locked} onClick={() => detach(side)}>Detach</ChromeButton>
      </div>;
    })}
  </section>;
}
