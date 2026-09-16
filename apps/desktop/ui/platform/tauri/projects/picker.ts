import { invoke } from '@tauri-apps/api/core';
import { isBrowserPreview } from '../runtime.js';

/**
 * Interactive native dialog with no wall-clock deadline because selection is
 * paced by the person, not by the host.
 */
export const pickFolder = (title?: string): Promise<string | null> =>
  isBrowserPreview
    ? Promise.resolve('/mock/repositories')
    : invoke<string | null>('pick_folder', { title });
