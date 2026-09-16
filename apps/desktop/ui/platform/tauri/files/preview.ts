import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { SAMPLE_FILES, SAMPLE_WORKSPACE } from './preview-fixtures.js';

let mockWorkspace: Workspace | undefined;

/** The one browser-preview workspace shared with remaining repository fixtures. */
export const getMockWorkspace = async (): Promise<Workspace> => {
  if (!mockWorkspace) {
    mockWorkspace = structuredClone(SAMPLE_WORKSPACE);
  }
  return mockWorkspace;
};

/** A detached browser-preview directory listing, matching the previous IPC fixture. */
export const getMockFiles = (): Promise<typeof SAMPLE_FILES> => Promise.resolve(structuredClone(SAMPLE_FILES));
