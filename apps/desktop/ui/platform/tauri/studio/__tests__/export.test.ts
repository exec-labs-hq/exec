import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  native.invoke.mockReset();
  native.emit.mockClear();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

function desktop(): void {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
}

test('studioExport* wrappers invoke exact snake_case commands and preserve canonical export copy', async () => {
  desktop();
  const mod = await import('../export.js');

  native.invoke.mockResolvedValueOnce({ estSeconds: 6, estPeakMb: 220, motionSeconds: 0, bytes: 1024 });
  const est = await mod.studioExportEstimate({
    project_id: PROJECT_ID,
    size: 'project',
    fps: 30,
    quality: 'standard',
  });
  expect(est).toEqual({ estSeconds: 6, estPeakMb: 220, motionSeconds: 0, bytes: 1024 });
  expect(native.invoke).toHaveBeenLastCalledWith('studio_export_estimate', {
    project_id: PROJECT_ID,
    size: 'project',
    fps: 30,
    quality: 'standard',
  });

  native.invoke.mockResolvedValueOnce({ jobId: 'export-job-1' });
  const started = await mod.studioExportStart({
    project_id: PROJECT_ID,
    client_id: 'client-1',
    size: '1080p',
    fps: 30,
    quality: 'draft',
    name: 'launch-cut',
  });
  expect(started).toEqual({ jobId: 'export-job-1' });
  expect(native.invoke).toHaveBeenLastCalledWith('studio_export_start', {
    project_id: PROJECT_ID,
    client_id: 'client-1',
    size: '1080p',
    fps: 30,
    quality: 'draft',
    name: 'launch-cut',
  });

  native.invoke.mockResolvedValueOnce({ state: 'encoding', pct: 45 });
  const status = await mod.studioExportStatus({ job_id: 'export-job-1' });
  expect(status).toEqual({ state: 'encoding', pct: 45 });
  expect(native.invoke).toHaveBeenLastCalledWith('studio_export_status', { job_id: 'export-job-1' });

  native.invoke.mockResolvedValueOnce({});
  await mod.studioExportCancel({ job_id: 'export-job-1' });
  expect(native.invoke).toHaveBeenLastCalledWith('studio_export_cancel', { job_id: 'export-job-1' });

  native.invoke.mockResolvedValueOnce({});
  await mod.studioExportReveal({ job_id: 'export-job-1' });
  expect(native.invoke).toHaveBeenLastCalledWith('studio_export_reveal', { job_id: 'export-job-1' });

  native.invoke.mockRejectedValueOnce({ code: 'agent_busy', message: 'internal', retryable: true });
  await expect(
    mod.studioExportStart({
      project_id: PROJECT_ID,
      client_id: 'client-1',
      size: 'project',
      fps: 30,
      quality: 'standard',
    }),
  ).rejects.toMatchObject({
    code: 'agent_busy',
    message: 'The agent is still editing the timeline.',
    retryable: true,
  });
});

test('studioExportViewerSource validates 64-hex capability handle and rejects paths or bad ids', async () => {
  desktop();
  const { studioExportViewerSource, studioExportCancel } = await import('../export.js');
  const handle = 'a'.repeat(64);
  expect(studioExportViewerSource(PROJECT_ID, handle)).toBe(
    `exec-studio://${PROJECT_ID}/export/${handle}.mp4`,
  );
  expect(studioExportViewerSource('bad', handle)).toBeNull();
  expect(studioExportViewerSource(PROJECT_ID, '/Users/alice/Downloads/out.mp4')).toBeNull();
  await expect(studioExportCancel({ job_id: '../escape' })).rejects.toThrow('invalid');
});
