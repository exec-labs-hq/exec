import { useState } from 'react';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { resolveImageChoice, type ImageModelChoice } from '../model/image-catalog.js';
import { readImageSettings, type ImageParams, type ImageSettings } from '../model/image-settings.js';
import { useCanvasComposerSession } from './useCanvasComposerSession.js';
import { useImageModelCatalog, type ImageCatalogState } from './useImageModelCatalog.js';

/** Run choices remembered in UI memory at most for this many tabs. */
export const RUN_CHOICE_TABS = 12;
const NOTHING: ImageSettings = { model: null, params: {} };

export interface ImageModelState {
  choice: ImageModelChoice;
  catalog: ImageCatalogState;
  saved: ImageSettings;
  /** Choose for the next run of this tab only. */
  choose: (ref: string) => void;
  /** Writes the project default with the complete model and params pair; false when refused or failed. */
  persist: (ref: string, params: ImageParams) => Promise<boolean>;
}

/** The image model the composer will send: run choice, saved default, catalog default, in native order. */
export function useImageModelChoice(tab: CanvasWorkspaceTab | null): ImageModelState {
  const { lifetimeKey, session, view } = useCanvasComposerSession(tab);
  const catalog = useImageModelCatalog(lifetimeKey, tab !== null);
  const [runs, setRuns] = useState<{ lifetime: string; entries: ReadonlyArray<readonly [string, string]> }>({ lifetime: '', entries: [] });
  const saved = view?.project ? readImageSettings(view.project) : NOTHING;
  const run = tab && runs.lifetime === lifetimeKey ? runs.entries.find(([id]) => id === tab.id)?.[1] ?? null : null;
  return {
    choice: resolveImageChoice(run, saved, catalog.catalog),
    catalog,
    saved,
    choose: (ref) => {
      if (!tab) return;
      setRuns((current) => {
        const kept = current.lifetime === lifetimeKey ? current.entries.filter(([id]) => id !== tab.id) : [];
        return { lifetime: lifetimeKey, entries: [...kept, [tab.id, ref] as const].slice(-RUN_CHOICE_TABS) };
      });
    },
    persist: async (ref, params) => {
      if (!session) return false;
      try {
        return await session.edit({ kind: 'image_settings', model: ref, params: { ...params } });
      } catch {
        return false;
      }
    },
  };
}
