import { invoke } from '@tauri-apps/api/core';
import type {
  HarnessArtifactRange,
  ItemArtifactSummary,
} from '../../../entities/harness/model/artifacts.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const unavailable = <T>(message: string): Promise<T> => Promise.reject(new Error(message));

export const readHarnessArtifactRange = (
  artifactId: string,
  offset: number,
  length: number,
): Promise<HarnessArtifactRange> =>
  isBrowserPreview
    ? unavailable('Local output is unavailable in the browser preview.')
    : invokeFinite('harness_artifact_read_range', {
      artifact_id: artifactId,
      offset,
      length,
    });

export const getHarnessItemArtifacts = (itemId: string): Promise<ItemArtifactSummary[]> =>
  isBrowserPreview
    ? Promise.resolve([])
    : invokeFinite('harness_item_artifacts', { item_id: itemId });

/** A person-paced native save sheet intentionally has no IPC watchdog. */
export const saveHarnessArtifactCopy = (
  artifactId: string,
  suggestedName: string,
): Promise<boolean> =>
  isBrowserPreview
    ? Promise.resolve(false)
    : invoke<boolean>('harness_artifact_save_copy', {
      artifact_id: artifactId,
      suggested_name: suggestedName,
    });

export const openHarnessArtifactLocal = (artifactId: string): Promise<void> =>
  isBrowserPreview
    ? unavailable('Local output is unavailable in the browser preview.')
    : invokeFinite('harness_artifact_open_local', { artifact_id: artifactId });
