import { invoke } from '@tauri-apps/api/core';
import { isBrowserPreview } from '../runtime.js';

/**
 * Opens the system file chooser and returns the absolute paths the person picked, or none when
 * they cancel. An interactive native dialog has no wall-clock deadline because selection is paced
 * by the person, not by the host.
 */
export const pickAttachments = (): Promise<string[]> =>
  isBrowserPreview ? Promise.resolve([]) : invoke<string[]>('pick_attachments');
