import { useMemo, useRef } from 'react';
import { buildLayerTreeModel, type LayerTreeModel } from '@exec-studio/input/layers/model';
import type { ComposerMentionSource } from '../../../conversations/composer/context/public.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { searchLayerModel } from '../model/layer-mentions.js';
import { useCanvasComposerSession } from './useCanvasComposerSession.js';
import type { CanvasComposerContext } from './useCanvasComposerContext.js';

/**
 * `@layer` source over the current page. The copied layer model is built once per palette session: a
 * search with an empty query starts a session, later keystrokes reuse it, and a new selection revision
 * drops it. No traversal runs per keystroke.
 */
export function useLayerMentionSource(tab: CanvasWorkspaceTab | null, context: CanvasComposerContext): ComposerMentionSource | null {
  const { view } = useCanvasComposerSession(tab);
  const editor = view?.state === 'ready' ? view.editor : null;
  const revision = context.snapshot?.revision ?? -1;
  const add = useRef(context.addMention);
  add.current = context.addMention; // the latest closure, without rebuilding the source on every render
  return useMemo(() => {
    if (!editor || revision < 0) return null;
    let model: LayerTreeModel | null = null;
    return {
      search: (query, limit) => {
        if (!model || query === '') model = buildLayerTreeModel(editor.graph, editor.state.currentPageId);
        return searchLayerModel(model, query, limit);
      },
      onSelect: (id) => editor.graph.getNode(id) !== undefined && add.current(id),
    };
  }, [editor, revision]);
}
