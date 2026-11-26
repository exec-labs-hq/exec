import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { validateCommandResponse } from './dto-validators.js';
import { validateEventPayload } from './event-map.js';

const HASH64 = 'a'.repeat(64);
const SHA1 = 'b'.repeat(40);
const studioRoot = fileURLToPath(new URL('../../../../packages/studio', import.meta.url));

describe('Studio Video & Editor DTO Contract Parity', () => {
  test('scene still returns the requested frame and revision and refuses malformed requests', async () => {
    const host = new PlaywrightTauriHost();
    const args = {
      project_id: 'cp_00000000-0000-4000-8000-000000000001', client_id: 'client-1',
      scene_id: 'scene-1', expected_revision: 'sr2:0123456789abcdef', at_f: 12,
    };
    try {
      const result = await host.invoke('console', 'studio_scene_still', args);
      validateCommandResponse('studio_scene_still', result);
      expect(result).toMatchObject({ atF: args.at_f, revision: args.expected_revision });
      await expect(host.invoke('console', 'studio_scene_still', { ...args, expected_revision: 'pr1:0123456789abcdef' }))
        .rejects.toMatchObject({ code: 'invalid_arguments' });
      expect(() => validateCommandResponse('studio_scene_still', { ...result as object, atF: -1 })).toThrow();
    } finally {
      await host.dispose();
    }
  });

  test('all studio_* video/editor command responses and events validate strictly and fail closed', async () => {
    const prevHostDir = process.env.EXEC_E2E_STUDIO_HOST_DIR;
    const tempHostDir = await realpath(await mkdtemp(join(tmpdir(), 'parity-video-host-')));
    await promisify(execFile)(
      process.execPath,
      [join(studioRoot, 'packages/host/scripts/bundle.mjs'), '--out-dir', tempHostDir],
      { cwd: studioRoot, timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
    );
    process.env.EXEC_E2E_STUDIO_HOST_DIR = tempHostDir;
    const host = new PlaywrightTauriHost();
    try {
      const created = await host.invoke('console', 'studio_project_create', {
        thread_id: 'wt-main', title: 'Contract Reel', draft: true, editor: true,
      }) as { projectId: string; slug: string };
      const opened = await host.invoke('console', 'studio_project_open', {
        thread_id: 'wt-main', slug: created.slug, client_id: 'client-1', draft: true, editor_project_id: created.projectId,
      });
      validateCommandResponse('studio_project_open', opened);

      const edited = await host.invoke('console', 'studio_timeline_edit', {
        project_id: created.projectId, client_id: 'client-1',
        ops: [
          { op: 'settings', width: 1280, height: 720, fps: 30, require_empty: true },
          { op: 'track_add', id: 't_main', kind: 'motion', name: 'Scenes' },
        ],
      });
      validateCommandResponse('studio_timeline_edit', edited);

      const estimate = await host.invoke('console', 'studio_export_estimate', {
        project_id: created.projectId, client_id: 'client-1', size: '720p', fps: 30, quality: 'draft',
      });
      validateCommandResponse('studio_export_estimate', estimate);

      const folder = await host.invoke('console', 'pick_folder', { title: 'Export' }) as string;
      const started = await host.invoke('console', 'studio_export_start', {
        project_id: created.projectId, client_id: 'client-1', size: '720p', fps: 30, quality: 'draft', folder,
      }) as { jobId: string };
      validateCommandResponse('studio_export_start', started);

      const status = await host.invoke('console', 'studio_export_status', { job_id: started.jobId });
      validateCommandResponse('studio_export_status', status);
      validateCommandResponse('studio_export_reveal', await host.invoke('console', 'studio_export_reveal', { job_id: started.jobId }));
      validateCommandResponse('studio_export_cancel', await host.invoke('console', 'studio_export_cancel', { job_id: started.jobId }));

      validateCommandResponse('studio_generate_audio', await host.invoke('console', 'studio_generate_audio', {
        project_id: created.projectId, client_id: 'client-1', request: { kind: 'music', prompt: 'ambient synth' },
      }));
      validateCommandResponse('studio_generated_audio_list', await host.invoke('console', 'studio_generated_audio_list', {}));
      validateCommandResponse('studio_media_transcribe', await host.invoke('console', 'studio_media_transcribe', {
        project_id: created.projectId, client_id: 'client-1', kind: 'transcribe', clip: 'c1',
      }));
      validateCommandResponse('studio_generation_chips', await host.invoke('console', 'studio_generation_chips', {
        project_id: created.projectId, client_id: 'client-1', kind: 'music', prompt: 'beat',
      }));
      validateCommandResponse('studio_media_models', await host.invoke('console', 'studio_media_models', { kind: 'music' }));
      validateCommandResponse('studio_media_default', await host.invoke('console', 'studio_media_default', { kind: 'music' }));
      validateCommandResponse('studio_media_default_set', await host.invoke('console', 'studio_media_default_set', {
        kind: 'music', model: 'openrouter:google/lyria',
      }));
      validateCommandResponse('studio_media_derive_status', await host.invoke('console', 'studio_media_derive_status', {
        project_id: created.projectId, hashes: [SHA1],
      }));
      validateCommandResponse('studio_media_lease', await host.invoke('console', 'studio_media_lease', {
        project_id: created.projectId, hash: SHA1, target: { kind: 'audio' },
      }));

      validateEventPayload('studio://export', { jobId: 'exp_12345678', projectId: created.projectId, state: 'encoding', pct: 42 });
      validateEventPayload('studio://derived', { projectId: created.projectId, hash: SHA1, recipe: 'peaks-v1', state: 'ready' });
      validateEventPayload('studio://player-playhead', {
        projectId: created.projectId, frame: 30, playing: true, muted: false, source: 'console',
      });

      expect(() => validateCommandResponse('studio_export_start', { jobId: '../bad/job' })).toThrow();
      expect(() => validateCommandResponse('studio_media_lease', { token: 'short', expiresInMs: 60_000 })).toThrow();
      expect(() => validateEventPayload('studio://export', { jobId: 'exp_1', state: 'bogus', pct: 0 })).toThrow();
      expect(() => validateEventPayload('studio://derived', { projectId: 'p1', hash: 'not-sha1', recipe: 'peaks-v1', state: 'ready' })).toThrow();
      expect(() => validateCommandResponse('studio_generated_audio_import', { nodeId: 'n1', hash: HASH64 })).toThrow();
    } finally {
      await host.dispose();
      if (prevHostDir === undefined) delete process.env.EXEC_E2E_STUDIO_HOST_DIR;
      else process.env.EXEC_E2E_STUDIO_HOST_DIR = prevHostDir;
      await rm(tempHostDir, { recursive: true, force: true });
    }
  });
});
