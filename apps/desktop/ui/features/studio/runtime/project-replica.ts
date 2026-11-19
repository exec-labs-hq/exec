import { createDefaultEditorState, createEditor, type Editor, type EditorOptions } from '@exec-studio/core/editor';
import { bindProjectGraph, createOrigin, createProjectGraph, type ProjectDoc } from '@exec-studio/sync';
import type { StudioHistoryState } from '../model/project-view.js';
import { createCommitRecorder } from './commit-recorder.js';
import { createHostUndoPort } from './host-undo-port.js';

interface Options {
  clientId: string;
  pageId: string | null;
  isLive: () => boolean;
  history: () => StudioHistoryState;
  getViewportSize: () => { width: number; height: number };
  settleInput: () => void;
  admit: (update: Uint8Array, label: string) => boolean;
  onRefused: () => void;
  onFailure: (reason: unknown) => void;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  loadFont?: EditorOptions['loadFont'];
  onImageDemand?: EditorOptions['onImageDemand'];
  imageDemandActive?: EditorOptions['imageDemandActive'];
  imagePixels?: EditorOptions['imagePixels'];
  imageSize?: EditorOptions['imageSize'];
}

function firstPageId(graph: ReturnType<typeof createProjectGraph>): string {
  const first = graph.getPages()[0];
  if (!first) throw new Error('This canvas has no pages.');
  return first.id;
}

/** The caller already imported the authority snapshot into this sole Doc. */
export function createProjectReplica(project: ProjectDoc, options: Options) {
  let disposed = false;
  let recorder: ReturnType<typeof createCommitRecorder> | null = null;
  const origin = createOrigin({ actor: 'person:ui', clientId: options.clientId, label: 'Edit canvas' });
  const undo = createHostUndoPort({
    isLive: () => !disposed && options.isLive(),
    history: options.history,
    commit: label => recorder?.commit(label) ?? false,
    onRefused: options.onRefused, onFailure: options.onFailure,
    undo: options.undo, redo: options.redo,
  });
  const graph = createProjectGraph(project);
  const pageId = options.pageId && project.pages.toArray().includes(options.pageId)
    ? options.pageId : firstPageId(graph);
  const editor: Editor = createEditor({
    graph, state: createDefaultEditorState(pageId), skipInitialGraphSetup: true, undo,
    getViewportSize: options.getViewportSize,
    ...(options.loadFont ? { loadFont: options.loadFont } : {}),
    ...(options.onImageDemand ? { onImageDemand: options.onImageDemand } : {}),
    ...(options.imageDemandActive ? { imageDemandActive: options.imageDemandActive } : {}),
    ...(options.imagePixels ? { imagePixels: options.imagePixels } : {}),
    ...(options.imageSize ? { imageSize: options.imageSize } : {}),
  });
  const binding = bindProjectGraph(project, editor, () => origin, { reuseImportedGraph: true });
  editor.subscribeToGraph();
  recorder = createCommitRecorder({
    project, binding, origin,
    isLive: () => !disposed && options.isLive(),
    admit: options.admit,
  });
  return {
    project, editor, binding, settleInput: options.settleInput,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      // Destroy flushes the copied binding. Fence capture before that flush.
      recorder?.detach(); recorder = null;
      try { binding.destroy(); }
      finally {
        try { undo.discardBatches(); }
        finally {
          try { editor.dispose(); }
          finally { project.doc.destroy(); }
        }
      }
    },
  };
}
