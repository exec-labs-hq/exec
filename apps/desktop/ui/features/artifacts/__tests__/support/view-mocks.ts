import { vi } from 'vitest';
import type { ArtifactOpenSnapshot } from '../../../../platform/tauri/artifacts.js';

/** Stand-ins for the native calls `ArtifactView` makes; the test files route their `vi.mock` here. */
export const mocks = {
  open: vi.fn<(args: Record<string, unknown>) => Promise<ArtifactOpenSnapshot>>(),
  readFile: vi.fn(),
  reveal: vi.fn(),
  pageOpen: vi.fn<(token: string, rect: unknown) => Promise<string>>(),
  pageLoad: vi.fn<(label: string, token: string) => Promise<null>>(),
  pageReload: vi.fn<(label: string) => Promise<null>>(),
  pagePrint: vi.fn<(label: string) => Promise<null>>(),
  pageRelease: vi.fn<(label: string) => Promise<null>>(),
};

/** Call after resetting `mocks`: native page calls succeed unless a test says otherwise. */
export function resetPageMocks(): void {
  mocks.pageOpen.mockResolvedValue('artifact-page-0');
  for (const call of [mocks.pageLoad, mocks.pageReload, mocks.pagePrint, mocks.pageRelease]) {
    call.mockResolvedValue(null);
  }
}
export const listeners = new Map<string, (payload: unknown) => void>();

export const artifactsModule = {
  artifactProjectOpen: (args: Record<string, unknown>) => mocks.open(args),
  artifactProjectCopyPath: vi.fn().mockResolvedValue('/repo/artifacts/sprint-metrics'),
  artifactProjectReadFile: (...args: unknown[]) => mocks.readFile(...args),
  artifactProjectReveal: (...args: unknown[]) => mocks.reveal(...args),
  artifactProjectList: vi.fn().mockResolvedValue({ artifacts: [] }),
  artifactProjectDiscardDraft: vi.fn().mockResolvedValue(null),
  artifactPageOpen: (token: string, rect: unknown) => mocks.pageOpen(token, rect),
  artifactPageLoad: (label: string, token: string) => mocks.pageLoad(label, token),
  artifactPageReload: (label: string) => mocks.pageReload(label),
  artifactPagePrint: (label: string) => mocks.pagePrint(label),
  artifactPageRelease: (label: string) => mocks.pageRelease(label),
  artifactPageSetBounds: vi.fn().mockResolvedValue(null),
  artifactPageSetFrozen: vi.fn().mockResolvedValue(null),
  artifactPageSnapshot: vi.fn().mockResolvedValue(''),
  artifactPagesSetTheme: vi.fn().mockResolvedValue(null),
};

export const eventsModule = {
  on: vi.fn((event: string, cb: (payload: unknown) => void) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  }),
};
