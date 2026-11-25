import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PlaywrightTauriHost } from './tauri-host.js';
import { assertValidStudioProjectEdit } from './studio-native-validation.js';

const slugKey = (slug: string, draft: boolean, editor?: boolean) => `${editor ? 'editor:' : ''}${draft ? 'draft' : 'saved'}:${slug}`;
const slugifyTitle = (title: string): string => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'canvas';

export function registerStudioProjectHandlers(host: PlaywrightTauriHost): void {
  const studio = host.studio;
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
