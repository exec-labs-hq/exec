import type { StudioImageCatalog, StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import type { ImageSettings } from './image-settings.js';

export type ImageModelChoice =
  | { ref: string; source: 'run' | 'saved' | 'catalog_default' | 'unverified' }
  | { ref: null; source: 'none' };

/**
 * Mirrors native order: the run choice, the saved project model, then the catalog default. A ref the
 * loaded catalog does not list is none, never another paid model. With no catalog the ref goes through
 * unverified, because native validates it against the fresh catalog before any purchase.
 */
export function resolveImageChoice(run: string | null, saved: ImageSettings, catalog: StudioImageCatalog | null): ImageModelChoice {
  if (!catalog) {
    const ref = run ?? saved.model;
    return ref ? { ref, source: 'unverified' } : { ref: null, source: 'none' };
  }
  const [ref, source] = run ? [run, 'run'] as const : saved.model ? [saved.model, 'saved'] as const : [catalog.defaultRef, 'catalog_default'] as const;
  return ref && catalog.models.some((model) => model.ref === ref) ? { ref, source } : { ref: null, source: 'none' };
}

export function searchModels(models: readonly StudioImageModel[], query: string): StudioImageModel[] {
  const needle = query.trim().toLowerCase();
  return needle ? models.filter((model) => `${model.name} ${model.maker}`.toLowerCase().includes(needle)) : [...models];
}

/** Recommended (featured, by rank) and every model, both filtered by the search text. */
export function catalogSections(catalog: StudioImageCatalog, query: string): { recommended: StudioImageModel[]; all: StudioImageModel[] } {
  const all = searchModels(catalog.models, query);
  const searching = query.trim() !== '';
  return { recommended: searching ? [] : all.filter((model) => model.featured).sort((a, b) => a.rank - b.rank), all };
}
