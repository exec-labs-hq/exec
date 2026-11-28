import { randomUUID } from 'node:crypto';
import type { PlaywrightTauriHost } from './tauri-host.js';
import { assertValidStudioExportStart, assertValidStudioSceneStill } from './studio-native-validation.js';

const HASH64 = 'a'.repeat(64);
const EMPTY_MEDIA_CATALOG = { updated_at: '2026-11-20T00:00:00Z', default: '', models: [] as unknown[] };

/**
 * Editor commands use the bundled Studio child for timeline edits. Export status is a deterministic stand-in
 * that reports `done` on the first status read, so specs that open the panel never wait on a helper.
 */
export function registerStudioVideoHandlers(host: PlaywrightTauriHost): void {
  const exportJobs = new Map<string, { projectId: string }>();
  const mediaDefaults = new Map<string, string | null>();
  const reply = <T>(value: T) => async () => value;

  host.registerHandler('studio_export_estimate', reply({ estSeconds: 12, estPeakMb: 200, motionSeconds: 0, bytes: 5_000_000 }));
  host.registerHandler('studio_export_start', async (args) => {
    assertValidStudioExportStart(args, (folder) => host.isPickedFolderGranted(folder));
    const jobId = `exp_${randomUUID().slice(0, 8)}`;
    exportJobs.set(jobId, { projectId: String(args.project_id) });
    return { jobId };
  });
  host.registerHandler('studio_export_status', async (args) => {
    const job = exportJobs.get(String(args.job_id));
    if (!job) return { state: 'cancelled', pct: 0 };
    return { state: 'done', pct: 100, output: { handle: HASH64, projectId: job.projectId, fileName: 'Canvas-export.mp4', bytes: 5_000_000, durationMs: 15_000, planHash: '0'.repeat(64) } };
  });
  host.registerHandler('studio_export_cancel', async (args) => { exportJobs.delete(String(args.job_id)); return {}; });
  host.registerHandler('studio_export_reveal', reply({}));
  host.registerHandler('studio_generate_audio', async () => ({ generationId: `gen_${randomUUID().slice(0, 8)}`, placeholders: [], clip: `audio_${randomUUID().slice(0, 8)}` }));
  host.registerHandler('studio_generated_audio_list', reply({ items: [], nextCursor: null }));
  host.registerHandler('studio_generated_audio_import', async () => { throw new Error('Generated audio unavailable'); });
  host.registerHandler('studio_media_transcribe', async () => ({ generationId: `gen_${randomUUID().slice(0, 8)}` }));
  host.registerHandler('studio_generation_chips', reply({}));
  host.registerHandler('studio_media_models', reply(EMPTY_MEDIA_CATALOG));
  host.registerHandler('studio_media_default', async (args) => ({ model: mediaDefaults.get(String(args.kind)) ?? null }));
  host.registerHandler('studio_media_default_set', async (args) => {
    const model = typeof args.model === 'string' && args.model.length > 0 ? args.model : null;
    mediaDefaults.set(String(args.kind), model);
    return { model };
  });
  host.registerHandler('studio_media_derive_status', reply({}));
  host.registerHandler('studio_media_lease', reply({ token: HASH64, expiresInMs: 60_000 }));
  // Browser fixtures do not start the native frame capture helper.
  host.registerHandler('studio_scene_still', async (args) => {
    assertValidStudioSceneStill(args);
    return { hash: HASH64.slice(0, 40), ext: 'png', atF: args.at_f, revision: args.expected_revision };
  });
  host.registerHandler('studio_timeline_edit', args => host.studio.call('timeline.edit', {
    projectId: String(args.project_id), clientId: String(args.client_id),
    actor: `person:${host.state.fapi.userId}`, ops: args.ops,
  }));
  host.registerHandler('studio_motion3d_presets', reply({ presets: [] }));
  host.registerHandler('studio_motion3d_create_preset', args => host.studio.call('motion3d.place_preset', {
    projectId: String(args.project_id), clientId: String(args.client_id),
    actor: `person:${host.state.fapi.userId}`, presetId: args.preset_id,
    ...(args.track_id !== undefined ? { trackId: args.track_id } : {}),
    ...(args.start_f !== undefined ? { startF: args.start_f } : {}),
  }));
  host.registerHandler('studio_motion3d_patch', args => host.studio.call('motion3d.patch', {
    projectId: String(args.project_id), clientId: String(args.client_id),
    actor: `person:${host.state.fapi.userId}`, clipId: String(args.clip_id),
    patch: args.patch, ...(args.scope !== undefined ? { scope: args.scope } : {}),
    ...(args.expected_version !== undefined ? { expectedVersion: args.expected_version } : {}),
  }));
  host.registerHandler('studio_motion3d_import_glb', reply({ cancelled: true }));
  host.registerHandler('studio_video_package', async (args) => {
    if (!host.isPickedFolderGranted(String(args.output_folder ?? ''))) {
      throw Object.assign(new Error('Choose an export folder with the folder picker.'), { code: 'invalid_arguments', retryable: false });
    }
    return { outputFolder: String(args.output_folder), bytes: 4_096, files: 3, schema: 1 };
  });
}
