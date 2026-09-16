import { afterEach, expect, test, vi } from 'vitest';
import type { TranscriptIntegrityReport } from '../../../../entities/harness/model/transcript-integrity.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview leaves transcript integrity unavailable', async () => {
  const { getTranscriptIntegrity } = await import('../integrity.js');

  await expect(getTranscriptIntegrity()).rejects.toThrow(
    'Transcript integrity is unavailable in the browser preview.',
  );
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native transcript integrity uses the finite command path', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const report = {} as TranscriptIntegrityReport;
  mocks.invokeFinite.mockResolvedValue(report);
  const { getTranscriptIntegrity } = await import('../integrity.js');

  await expect(getTranscriptIntegrity()).resolves.toBe(report);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('harness_transcript_integrity');
});
