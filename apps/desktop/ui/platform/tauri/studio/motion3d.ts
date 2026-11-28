/** 3D motion preset, scene patch, and `.glb` model import Tauri wrappers. */
import type { Scene3DPatchOp } from 'exec-video/scene3d';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const UNAVAILABLE = 'Canvases are unavailable in the browser preview.';
const PROJECT_ID_PATTERN = /^cp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VALID_PRESET_IDS: Readonly<Record<string, true>> = {
  'product-orbit': true,
  'cards-in-depth': true,
  'audio-pulse': true,
};

export const STUDIO_MOTION3D_PATCH_MAX_OPS = 64;

export type Motion3dPresetId = 'product-orbit' | 'cards-in-depth' | 'audio-pulse';
export type Motion3dSharedScope = 'single' | 'all';

export interface StudioMotion3dPreset {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly durationMs: number;
}

export interface StudioMotion3dPresetsResult {
  readonly presets: readonly StudioMotion3dPreset[];
}

export interface StudioMotion3dCreatePresetResult {
  readonly clipId: string;
  readonly version: string;
  readonly sourceHash: string;
  readonly durationF: number;
}

export interface StudioMotion3dAssetRef {
  readonly hash: string;
  readonly ext: string;
  readonly bytes?: number;
}

export interface StudioMotion3dPatchResult {
  readonly clip: string;
  readonly version: string;
  readonly sourceHash: string;
  readonly revision: number;
  readonly affectedClips: readonly string[];
}

export type StudioMotion3dImportGlbResult =
  | { readonly canceled: true }
  | { readonly canceled: false; readonly hash: string; readonly ext: 'glb'; readonly bytes: number; readonly label: string };

export const studioMotion3dPresets = (args: { project_id: string }): Promise<StudioMotion3dPresetsResult> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (!PROJECT_ID_PATTERN.test(args.project_id)) return Promise.reject(new Error('Project identifier is invalid.'));
  return invokeFinite<StudioMotion3dPresetsResult>('studio_motion3d_presets', { project_id: args.project_id });
};

export const studioMotion3dCreatePreset = (args: {
  project_id: string;
  client_id: string;
  preset_id: 'product-orbit' | 'cards-in-depth' | 'audio-pulse';
  playhead_frame: number;
}): Promise<StudioMotion3dCreatePresetResult> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (
    !PROJECT_ID_PATTERN.test(args.project_id)
    || !args.client_id
    || VALID_PRESET_IDS[args.preset_id] !== true
    || !Number.isInteger(args.playhead_frame)
    || args.playhead_frame < 0
  ) {
    return Promise.reject(new Error('3D scene preset arguments are invalid.'));
  }
  return invokeFinite<StudioMotion3dCreatePresetResult>('studio_motion3d_create_preset', {
    project_id: args.project_id,
    client_id: args.client_id,
    preset_id: args.preset_id,
    playhead_frame: args.playhead_frame,
  });
};

export const studioMotion3dPatch = (args: {
  project_id: string;
  client_id: string;
  clip_id: string;
  expected_version: string;
  shared_scope?: 'single' | 'all';
  assets?: Record<string, { hash: string; ext: string; bytes?: number }>;
  ops: readonly Scene3DPatchOp[];
}): Promise<StudioMotion3dPatchResult> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (
    !PROJECT_ID_PATTERN.test(args.project_id)
    || !args.client_id
    || !args.clip_id
    || !args.expected_version
    || args.ops.length === 0
    || args.ops.length > STUDIO_MOTION3D_PATCH_MAX_OPS
  ) {
    return Promise.reject(new Error('3D scene edit arguments are invalid.'));
  }
  return invokeFinite<StudioMotion3dPatchResult>('studio_motion3d_patch', {
    project_id: args.project_id,
    client_id: args.client_id,
    clip_id: args.clip_id,
    expected_version: args.expected_version,
    ...(args.shared_scope !== undefined ? { shared_scope: args.shared_scope } : {}),
    ...(args.assets !== undefined ? { assets: args.assets } : {}),
    ops: args.ops,
  });
};

export const studioMotion3dImportGlb = (args: { project_id: string }): Promise<StudioMotion3dImportGlbResult> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (!PROJECT_ID_PATTERN.test(args.project_id)) return Promise.reject(new Error('Project identifier is invalid.'));
  return invokeFinite<StudioMotion3dImportGlbResult>('studio_motion3d_import_glb', { project_id: args.project_id });
};
