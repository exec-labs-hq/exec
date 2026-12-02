type VideoPackage = typeof import('../src/index.ts');

export const BLOCKS_DIR: string;
export const PREVIEW_WIDTH: number;
export const EXEC_MEDIA_FALLBACK_BUILD_TIMEOUT_MS: number;
export function previewBudget(meta: { family: string }): number;
export function previewProgress(id: string): number;
export function resolveExecMediaBinary(): { binPath: string; cleanup: () => void };
export function captureBlockFrames(
  videoPackage: VideoPackage,
  binPath: string,
  meta: NonNullable<ReturnType<VideoPackage['getBlock']>>,
  progresses: readonly number[],
  options?: { previewBackdrop?: boolean },
): Buffer[];
