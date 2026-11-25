import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { newArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import { openEditTab, updateEditTab } from '../../../entities/workspace-tab/model/file-tabs.js';
import { openMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import { emptyWorkspaceTabs, type WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { artifactProjectList } from '../../../platform/tauri/artifacts.js';
import { studioProjectList } from '../../../platform/tauri/studio/projects.js';
import { resolveWorkspaceFileLink } from '../../../platform/tauri/files/entries.js';
import { getFileMetadata, readWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { generationMedia } from '../model/generation-media.js';
import type { LibraryItem } from '../model/types.js';

/** Resolve before navigation. A failed lookup leaves the Library and current work intact. */
export async function resolveLibraryTab(item: LibraryItem, threadId: string): Promise<WorkspaceTab> {
  if (item.kind === 'artifact') {
    const saved = await artifactProjectList({ thread_id: threadId });
    let found = saved.artifacts.find(value => value.artifactId === item.objectId);
    if (!found) {
      const drafts = await artifactProjectList({ thread_id: threadId, draft: true });
      found = drafts.artifacts.find(value => value.artifactId === item.objectId);
    }
    if (!found || found.missing || !found.artifactId) throw new Error('Artifact unavailable');
    return newArtifactTab({ ...found, artifactId: found.artifactId, threadId });
  }
  const mediaKind = item.kind === 'generation' ? generationMedia(item.relativePath || item.title).kind : null;
  const openOwningProject = item.kind === 'canvas'
    || (item.kind === 'generation' && (
      item.state === 'draft'
      || (Boolean(item.sourceCanvasId) && (mediaKind === 'audio' || mediaKind === 'video' || item.relativePath.startsWith('editor/')))
    ));
  if (openOwningProject) {
    const projectId = item.kind === 'generation' ? item.sourceCanvasId : item.objectId;
    for (const draft of [false, true]) {
      const result = await studioProjectList({ thread_id: threadId, draft });
      const found = result.projects.find(value => value.projectId === projectId && !value.missing);
      if (found?.projectId) return newCanvasTab({ ...found, projectId: found.projectId, threadId, draft });
    }
    if (item.kind === 'canvas' || item.state === 'draft') throw new Error('Canvas unavailable');
  }
  const file = item.path
    ? { name: item.title, path: item.path, kind: 'file' as const }
    : await resolveWorkspaceFileLink(threadId, item.relativePath);
  if (!file) throw new Error('File unavailable');
  const metadata = await getFileMetadata(file.path);
  let state = emptyWorkspaceTabs();
  if (/\.md$/i.test(file.name) && metadata.mode === 'editable') {
    const { content } = await readWorkspaceFile(file.path);
    state = openMarkdownTab(state, { path: file.path, threadId, name: file.name, content, metadata });
  } else {
    const loaded = metadata.mode === 'editable' ? await readWorkspaceFile(file.path) : null;
    state = openEditTab(state, file);
    state = updateEditTab(state, file.path, {
      metadata, language: metadata.language, readOnly: metadata.mode !== 'editable', dirty: false, error: null,
      ...(loaded ? { content: loaded.content, savedContent: loaded.content, language: loaded.language, readOnly: loaded.readOnly } : {}),
    });
  }
  const tab = state.tabs.find(value => value.id === state.activeId);
  if (!tab) throw new Error('File unavailable');
  return tab;
}
