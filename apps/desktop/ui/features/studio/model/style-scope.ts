import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';

/**
 * The folder a tab's style lives in, or null while there is none to write to: an unsaved tab keeps its files in
 * the drafts cache, and a view-only tab cannot be changed. Native checks the same facts again on every call.
 */
export function styleScope(tab: Pick<CanvasWorkspaceTab, 'surface' | 'slug' | 'draft' | 'readOnly'>): { surface: 'canvas' | 'editor'; slug: string } | null {
  if (tab.draft === true || tab.readOnly === true) return null;
  return { surface: tab.surface === 'editor' ? 'editor' : 'canvas', slug: tab.slug };
}
