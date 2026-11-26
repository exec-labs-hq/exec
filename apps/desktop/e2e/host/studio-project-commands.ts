import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PlaywrightTauriHost } from './tauri-host.js';
import { assertValidStudioProjectEdit } from './studio-native-validation.js';

const slugKey = (slug: string, draft: boolean, editor?: boolean) => `${editor ? 'editor:' : ''}${draft ? 'draft' : 'saved'}:${slug}`;
const slugifyTitle = (title: string, fallback = 'canvas'): string => {
  const clean = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/g, '');
  return clean || fallback;
};
const MAX_GUIDE_BYTES = 256 * 1024;
const MAX_PLAN_BYTES = 512 * 1024;
const MAX_RECEIPTS = 64;
const MOTION_IMPORT_ERRORS: Readonly<Record<string, { code: string; message: string; retryable?: boolean }>> = {
  scene_count: { code: 'motion_import_scene_count', message: 'This project contains multiple composition mounts. Import a folder with one scene.' },
  unsupported: { code: 'motion_import_unsupported', message: 'This motion project uses a feature Exec cannot import yet. Choose a folder with supported local assets.' },
  missing: { code: 'motion_import_missing', message: 'Choose a folder with an index.html motion project or a motion.md guide package.' },
  missing_asset: { code: 'motion_import_missing_asset', message: 'A referenced asset is missing from this motion folder.' },
  invalid: { code: 'motion_import_invalid', message: 'This motion project or guide could not be read. Check its files and try again.' },
  cycle: { code: 'motion_import_cycle', message: 'This motion project contains a circular scene reference.' },
  stale_source: { code: 'motion_import_stale_source', message: 'Files in this motion folder changed after inspection. Inspect the folder again before importing.' },
  timeout: { code: 'timeout', message: 'Inspecting or importing this motion folder timed out. Try again.', retryable: true },
};
const safeRelPath = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || !raw || raw.length > 180 || raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\') || raw.includes(':')) return null;
  if (/[\x00-\x1f\x7f]/.test(raw) || raw.split('/').some((s) => !s || s === '.' || s === '..')) return null;
  return raw;
};
const safeSceneId = (raw: unknown): string | null => (typeof raw === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : null);
const motionImportError = (reply: Record<string, unknown>): Error => {
  const mapped = MOTION_IMPORT_ERRORS[String(reply.reason ?? '')] ?? {
    code: 'unsupported_capability',
    message: 'This folder could not be imported. Choose a folder with a supported motion project.',
  };
  const scene = safeSceneId(reply.sceneId), file = safeRelPath(reply.relativePath);
  const ctx = scene && file ? ` (scene ${scene}, file ${file})` : scene ? ` (scene ${scene})` : file ? ` (file ${file})` : '';
  return Object.assign(new Error(`${mapped.message}${ctx}`), { code: mapped.code, retryable: mapped.retryable ?? false });
};
const sanitizeHostError = (err: unknown): Error => {
  const rawCode = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'unavailable';
  const rawMsg = err instanceof Error ? err.message : 'This folder could not be imported.';
  const safeMsg = rawMsg.includes('/') || rawMsg.includes('\\')
    ? 'This folder could not be imported. Choose a folder with a supported motion project.' : rawMsg;
  return Object.assign(new Error(safeMsg), { code: rawCode, retryable: rawCode === 'timeout' || rawCode === 'busy' });
};
const checkedBounded = (value: unknown, maxBytes: number, requireObj: boolean): unknown => {
  const ok = value && (!requireObj || (typeof value === 'object' && !Array.isArray(value)));
  if (!ok || Buffer.byteLength(JSON.stringify(value), 'utf8') > maxBytes) {
    throw Object.assign(new Error('This motion response could not be read.'), { code: 'unavailable', retryable: false });
  }
  return value;
};

export function registerStudioProjectHandlers(host: PlaywrightTauriHost): void {
  const studio = host.studio;
  const importReceipts = new Map<string, { result: Record<string, unknown>; projectDir: string }>();
  host.registerHandler('studio_motion_import_inspect', async (args) => {
    const sourceDirectory = String(args.source_folder ?? ''), threadId = String(args.thread_id ?? '');
    if (!threadId || !host.isPickedFolderGranted(sourceDirectory)) {
      throw Object.assign(new Error('Choose the motion folder again with the folder picker.'), { code: 'invalid_arguments', retryable: false });
    }
    let reply: Record<string, unknown>;
    try {
      reply = (await studio.call('editor.inspectMotionImport', { sourceDirectory })) as Record<string, unknown>;
    } catch (err) { throw sanitizeHostError(err); }
    if (reply.kind === 'plan') return { kind: 'plan', plan: checkedBounded(reply.plan, MAX_PLAN_BYTES, true) };
    if (reply.kind === 'guide') return { kind: 'guide', guide: checkedBounded(reply.guide, MAX_GUIDE_BYTES, false) };
    if (reply.kind === 'error') throw motionImportError(reply);
    throw Object.assign(new Error('The inspection did not return a valid result.'), { code: 'unavailable', retryable: false });
  });
  host.registerHandler('studio_motion_import', async (args) => {
    const sourceDirectory = String(args.source_folder ?? ''), threadId = String(args.thread_id ?? '');
    const requestId = args.request_id === undefined || args.request_id === null ? null : String(args.request_id);
    const expectedSnapshotHash = args.expected_snapshot_hash === undefined || args.expected_snapshot_hash === null ? null : String(args.expected_snapshot_hash);
    if (requestId !== null && !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) {
      throw Object.assign(new Error('Invalid import request identifier.'), { code: 'invalid_arguments', retryable: false });
    }
    if (expectedSnapshotHash !== null && !/^[0-9a-fA-F]{16,64}$/.test(expectedSnapshotHash)) {
      throw Object.assign(new Error('Invalid motion inspection snapshot hash.'), { code: 'invalid_arguments', retryable: false });
    }
    if (!threadId || !host.isPickedFolderGranted(sourceDirectory)) {
      throw Object.assign(new Error('Choose the motion folder again with the folder picker.'), { code: 'invalid_arguments', retryable: false });
    }
    const receiptKey = requestId ? `${threadId}:${requestId}` : null;
    if (receiptKey) {
      const cached = importReceipts.get(receiptKey);
      if (cached && existsSync(cached.projectDir)) return cached.result;
      if (cached) importReceipts.delete(receiptKey);
    }
    const { rootDir } = await studio.ensureRoot();
    const editorRoot = join(rootDir, 'editor');
    await mkdir(editorRoot, { recursive: true });
    const stageDirectory = await mkdtemp(join(editorRoot, '.motion-import-'));
    try {
      let imported: Record<string, unknown>;
      try {
        imported = (await studio.call('editor.prepareMotionImport', {
          sourceDirectory, stageDirectory, ...(expectedSnapshotHash ? { expectedSnapshotHash } : {}),
        })) as Record<string, unknown>;
      } catch (err) { throw sanitizeHostError(err); }
      if (imported.kind === 'guide') return { kind: 'guide', guide: checkedBounded(imported.guide, MAX_GUIDE_BYTES, false) };
      if (imported.kind === 'error') throw motionImportError(imported);
      if (imported.kind !== 'project' || typeof imported.projectId !== 'string' || typeof imported.title !== 'string') {
        throw Object.assign(new Error('The import did not return an Editor project.'), { code: 'unavailable', retryable: false });
      }
      const { projectId, title } = imported;
      const manifestRaw = await readFile(join(stageDirectory, 'project', 'canvas.json'), 'utf8');
      const manifest = JSON.parse(manifestRaw) as { id?: string; schema?: number; title?: string; timeline?: unknown };
      if (manifest.id !== projectId || manifest.schema !== 1 || manifest.title !== title || !manifest.timeline) {
        throw Object.assign(new Error('Staged motion project manifest is invalid.'), { code: 'unavailable', retryable: false });
      }
      const baseSlug = slugifyTitle(title, 'motion');
      let slug = baseSlug, suffix = 2;
      while (studio.projectsBySlug.has(slugKey(slug, false, true)) || existsSync(join(editorRoot, slug))) {
        const suf = `-${suffix++}`;
        slug = `${baseSlug.slice(0, Math.max(1, 64 - suf.length)).replace(/-$/g, '')}${suf}`;
      }
      const projectDir = join(editorRoot, slug);
      const wiringDir = join(rootDir, '.exec', 'editor', slug);
      await mkdir(wiringDir, { recursive: true });
      await rename(join(stageDirectory, 'project'), projectDir);
      const record = { projectId, slug, title, draft: false, editor: true, threadId, projectDir, wiringDir };
      studio.projectsBySlug.set(slugKey(slug, false, true), record);
      studio.projectsById.set(projectId, record);
      const result = { kind: 'project', projectId, slug, title };
      if (receiptKey) {
        if (importReceipts.size >= MAX_RECEIPTS) importReceipts.delete(importReceipts.keys().next().value!);
        importReceipts.set(receiptKey, { result, projectDir });
      }
      return result;
    } finally {
      await rm(stageDirectory, { recursive: true, force: true });
    }
  });
  host.registerHandler('studio_project_create', async (args) => {
    const title = String(args.title ?? 'Canvas').trim() || 'Canvas';
    const draft = Boolean(args.draft), threadId = String(args.thread_id ?? 'wt-main');
    const editor = args.editor === true;
    const baseSlug = slugifyTitle(title);
    let slug = baseSlug, suffix = 2;
    while (studio.projectsBySlug.has(slugKey(slug, draft, editor))) slug = `${baseSlug}-${suffix++}`;
    const { rootDir } = await studio.ensureRoot();
    const folder = editor ? (draft ? 'drafts/editor' : 'editor') : (draft ? 'drafts' : 'canvases');
    const projectDir = join(rootDir, folder, slug);
    const wiringDir = editor
      ? join(rootDir, ...(draft ? ['drafts'] : []), '.exec', 'editor', slug)
      : join(rootDir, '.exec', 'design', folder, slug);
    await mkdir(projectDir, { recursive: true }); await mkdir(wiringDir, { recursive: true });
    const created = await studio.call('project.create', {
      projectDir, title, ...(studio.defaultImageModel ? { imageModel: studio.defaultImageModel } : {}),
    });
    const projectId = String(created.projectId);
    const record = { projectId, slug, title, draft, editor, threadId, projectDir, wiringDir };
    studio.projectsBySlug.set(slugKey(slug, draft, editor), record);
    studio.projectsById.set(projectId, record);
    return { projectId, slug, dirLabel: editor ? `${folder}/${slug}` : (draft ? `.exec/drafts/${slug}` : `canvases/${slug}`), draft };
  });
  host.registerHandler('studio_project_list', async (args) => {
    const draft = Boolean(args.draft);
    const matching = [...studio.projectsById.values()].filter((p) => p.draft === draft && p.threadId === args.thread_id);
    if (matching.length === 0) return { projects: [] };
    const listed = await studio.call('project.list', { dirs: matching.map((p) => p.projectDir) });
    const rawList = Array.isArray(listed.projects) ? (listed.projects as Record<string, unknown>[]) : [];
    return {
      projects: matching.map((rec, idx) => {
        const item = rawList[idx] ?? {};
        return {
          slug: rec.slug, title: String(item.title ?? rec.title),
          pages: Array.isArray(item.pages) ? item.pages : [{ id: '0:1', name: 'Page 1', file: 'pages/page-1.pen' }],
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '2026-10-16T12:00:00Z',
          missing: false as const, projectId: rec.projectId, ...(rec.editor ? { surface: 'editor' } : {}),
        };
      }),
    };
  });
  host.registerHandler('studio_project_open', async (args) => {
    const slug = String(args.slug ?? 'canvas'), draft = Boolean(args.draft), clientId = String(args.client_id ?? 'client-1');
    const editorProjectId = typeof args.editor_project_id === 'string' ? args.editor_project_id : null;
    let record = editorProjectId ? studio.projectsById.get(editorProjectId)
      : studio.projectsBySlug.get(slugKey(slug, draft)) ?? [...studio.projectsById.values()].find((p) => p.slug === slug && !p.editor);
    if (editorProjectId && (!record || record.slug !== slug || record.draft !== draft)) throw new Error('Video project does not match this folder.');
    if (!record) {
      const created = (await host.invoke('console', 'studio_project_create', { thread_id: args.thread_id ?? 'wt-main', title: slug, draft })) as { projectId: string };
      record = studio.projectsById.get(created.projectId)!;
    }
    const { blobDir } = await studio.ensureRoot();
    return studio.call('project.open', {
      projectDir: record.projectDir, wiringDir: record.wiringDir, blobDir, clientId, actor: `person:${host.state.fapi.userId}`,
      ...(typeof args.state_vector === 'string' ? { stateVector: args.state_vector } : {}),
    });
  });

  host.registerHandler('studio_project_close', async (args) => {
    await studio.call('project.close', { projectId: String(args.project_id), clientId: String(args.client_id) });
    return {};
  });
  const ownedDraft = (args: Record<string, unknown>) => {
    const record = studio.projectsById.get(String(args.project_id));
    if (!record || !record.draft || record.slug !== args.slug || record.threadId !== args.thread_id) {
      throw new Error('Canvas draft does not match this project.');
    }
    return record;
  };
  host.registerHandler('studio_project_publish_draft', async (args) => {
    const record = ownedDraft(args);
    await studio.call('project.unload', { projectId: record.projectId, discard: false });
    const manifest = JSON.parse(await readFile(join(record.projectDir, 'canvas.json'), 'utf8')) as { id: string; title: string };
    if (manifest.id !== record.projectId) throw new Error('Canvas identity changed before saving.');
    const baseSlug = slugifyTitle(manifest.title);
    let nextSlug = baseSlug;
    let suffix = 2;
    const { rootDir } = await studio.ensureRoot();
    const savedFolder = record.editor ? 'editor' : 'canvases';
    while (existsSync(join(rootDir, savedFolder, nextSlug))) nextSlug = `${baseSlug}-${suffix++}`;
    const projectDir = await studio.moveDraftToSaved(record, nextSlug);
    studio.projectsBySlug.delete(slugKey(record.slug, true, record.editor));
    record.draft = false;
    record.slug = nextSlug;
    record.title = manifest.title;
    record.projectDir = projectDir;
    studio.projectsBySlug.set(slugKey(nextSlug, false, record.editor), record);
    await host.emit('studio://catalog-changed', { threadId: record.threadId });
    // The renderer's draft lifecycle reopens its client through studio_project_open.
    return { slug: nextSlug, dirLabel: `${savedFolder}/${nextSlug}` };
  });
  host.registerHandler('studio_project_discard_draft', async (args) => {
    const record = ownedDraft(args);
    await studio.call('project.unload', { projectId: record.projectId, discard: true, projectDir: record.projectDir });
    const manifest = JSON.parse(await readFile(join(record.projectDir, 'canvas.json'), 'utf8')) as { id: string };
    if (manifest.id !== record.projectId) throw new Error('Canvas identity changed before deleting.');
    await rm(record.projectDir, { recursive: true, force: true });
    await rm(record.wiringDir, { recursive: true, force: true });
    studio.projectsBySlug.delete(slugKey(record.slug, true, record.editor));
    studio.projectsById.delete(record.projectId);
    return {};
  });
  host.registerHandler('studio_project_edit', async (args) => {
    assertValidStudioProjectEdit(args.edit);
    const projectId = String(args.project_id);
    const res = await studio.call('project.edit', {
      projectId, clientId: String(args.client_id), edit: args.edit as Record<string, unknown>,
      ...(typeof args.state_vector === 'string' ? { stateVector: args.state_vector } : {}),
    });
    const edit = args.edit as { kind?: string; title?: string } | undefined;
    const record = studio.projectsById.get(projectId);
    if (record && edit?.kind === 'title' && typeof edit.title === 'string') record.title = edit.title;
    return res;
  });
}
