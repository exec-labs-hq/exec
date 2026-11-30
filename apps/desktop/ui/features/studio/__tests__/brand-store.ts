import type { Variable } from '@exec-studio/scene-graph';
import type { BrandStore } from '../model/brand.js';

/** The slice of the editor the brand kit uses, backed by plain maps so undo steps can be counted. */
export function fakeStore() {
  const variables = new Map<string, Variable>();
  const collections = new Map<string, { id: string; name: string; modes: { modeId: string; name: string }[]; defaultModeId: string; variableIds: string[] }>();
  const batches: string[] = [];
  const nodes = new Map<string, string>();
  const images = new Set<string>();
  const listeners: Array<(node: unknown) => void> = [];
  const store = {
    state: { selectedIds: new Set<string>() },
    onEditorEvent: (_name: string, run: (node: unknown) => void) => { listeners.push(run); return () => { listeners.splice(listeners.indexOf(run), 1); }; },
    graph: { getNode: (id: string) => (nodes.has(id) ? { id, name: nodes.get(id), fills: images.has(id) ? [{ type: 'IMAGE' }] : [] } : undefined) },
    getVariablesByType: (type: string) => [...variables.values()].filter((v) => v.type === type),
    getCollections: () => [...collections.values()],
    addCollection: (c: never) => { collections.set((c as { id: string }).id, c); },
    addVariable: (v: Variable) => {
      variables.set(v.id, v);
      collections.get(v.collectionId)?.variableIds.push(v.id);
    },
    removeVariable: (id: string) => { variables.delete(id); },
    updateVariableValue: (id: string, mode: string, value: never) => { variables.get(id)!.valuesByMode[mode] = value; },
    undo: { runBatch: (label: string, run: () => void) => { batches.push(label); run(); } },
  };
  return { store: store as unknown as BrandStore, variables, collections, batches, nodes, images, selected: store.state.selectedIds, emit: (node: unknown) => listeners.slice().forEach((run) => run(node)) };
}
