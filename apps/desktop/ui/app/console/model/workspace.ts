import type { ThreadArtifacts } from '../../../entities/workspace/model/artifacts.js';
import type { FileNode } from '../../../entities/workspace/model/files.js';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { SAMPLE_ARTIFACTS, SAMPLE_FILES, SAMPLE_WORKSPACE } from '../../../platform/tauri/files/preview-fixtures.js';

export function emptyArtifacts(): ThreadArtifacts {
  return { tasks: [], code: [] };
}

export function emptyWorkspace(): Workspace {
  return { version: 1, repositories: [], threads: [] };
}

export function isBrowserWorkspaceHarness(): boolean {
  return import.meta.env.DEV && !('__TAURI_INTERNALS__' in window);
}

function forceEmpty(): boolean {
  return isBrowserWorkspaceHarness() && new URLSearchParams(window.location.search).has('empty');
}

export function getInitialWorkspace(): Workspace {
  return isBrowserWorkspaceHarness() && !forceEmpty() ? SAMPLE_WORKSPACE : emptyWorkspace();
}

export function getSampleFiles(): FileNode[] {
  return isBrowserWorkspaceHarness() && !forceEmpty() ? SAMPLE_FILES : [];
}

export function getInitialArtifacts(): ThreadArtifacts {
  return isBrowserWorkspaceHarness() && !forceEmpty() ? SAMPLE_ARTIFACTS : emptyArtifacts();
}
