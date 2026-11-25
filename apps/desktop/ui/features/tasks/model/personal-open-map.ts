import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import type { PersonalResourceOpened } from '../../../platform/tauri/personal-resources.js';
import type { PanelClaim } from './resource-panel-types.js';
import type { PanelResolveResult } from './resource-panel-ports.js';

/** Stable viewer-tab id for one native resource in one chat. */
export const personalTabId = (kind: string, resourceId: string): string => `personal:${kind}:${resourceId}`;

/**
 * Native admission to a viewer tab. Only what native admitted is shown: a display path is never read
 * back, so large, binary and metadata-only files wait for an opaque Document admission and say so.
 */
export function mapOpenedResource(opened: PersonalResourceOpened, claim: PanelClaim | null = null): PanelResolveResult {
  const { admission: a, threadId, title } = opened;
  const id = personalTabId(opened.kind, opened.resourceId);
  // Native access is exact: an archived chat opens Artifacts and Canvases view only.
  const readOnly = opened.access === 'read_only' ? { readOnly: true as const } : {};
  if (a.type === 'artifact') {
    return { status: 'ready', title, tab: { id, kind: 'artifact', title, artifactId: a.artifactId, slug: a.slug, threadId, draft: a.draft, versionId: null, ...readOnly } };
  }
  if (a.type === 'canvas') {
    return { status: 'ready', title, tab: { id, kind: 'canvas', title, projectId: a.projectId, slug: a.slug, threadId, draft: a.draft, pageId: null, ...(a.surface === 'editor' && { surface: a.surface }), ...readOnly } };
  }
  // The editor model key is owner-qualified and never a filesystem path; the relative path is display only.
  const modelKey = `personal://${encodeURIComponent(threadId)}/${encodeURIComponent(opened.resourceId)}/${encodeURIComponent(a.name)}`;
  const wireClaim = claim ? { worker_id: claim.workerId, generation: claim.generation, report_revision: claim.reportRevision } : null;
  const reader = a.mode !== 'editable' || a.contentKind !== 'text' || a.content === null;
  const metadata = { path: a.relativePath, name: a.name, size: a.size, modifiedAt: a.modifiedAt, language: a.language, contentKind: a.contentKind, mode: a.mode };
  const tab: WorkspaceTab = {
    id, kind: 'edit', title, path: modelKey, displayPath: a.relativePath, content: reader ? null : a.content, savedContent: reader ? null : a.content,
    ...(reader ? { personalDocument: { thread_id: threadId, resource_id: opened.resourceId, claim: wireClaim } } : {}), language: a.language,
    dirty: false, readOnly: a.readOnly || opened.access === 'read_only', metadata, error: null, hasErrors: false,
    ...(a.sha256 ? { personalSha256: a.sha256 } : {}),
  };
  return { status: 'ready', title, tab };
}
