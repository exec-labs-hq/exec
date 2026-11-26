import type { PlaywrightTauriHost } from './tauri-host.js';

type Files = Record<string, string>;
interface Version { id: string; number: number; createdAt: string; summary: string[]; entry: string; files: string[] }
interface Artifact {
  artifactId: string; slug: string; title: string; draft: boolean; folder: string;
  entry: string; currentVersion: number; versions: Version[];
  files: Files; snapshots: Map<string, Files>; updatedAt: string; pageToken: string;
}

/** Immutable source snapshots back both version selection and restore-to-new-head. */
export function registerArtifactProjectHandlers(host: PlaywrightTauriHost): void {
  const artifacts = new Map<string, Artifact>();
  const ref = (item: Artifact) => ({ artifactId: item.artifactId, slug: item.slug, title: item.title,
    draft: item.draft, folder: item.folder, updatedAt: item.updatedAt });
  const seed = (slug: string, title: string, draft = false): Artifact => {
    const v1 = { 'index.html': `<!doctype html><html><body><h1>${title} v1</h1></body></html>` };
    const v2 = { 'index.html': `<!doctype html><html><body><h1>${title} v2</h1><p>Interactive metric chart</p></body></html>`,
      'styles.css': 'body { font-family: sans-serif; }' };
    const item: Artifact = { artifactId: `art_${slug}`, slug, title, draft,
      folder: draft ? `.exec/drafts/artifacts/${slug}` : `artifacts/${slug}`,
      entry: 'index.html', currentVersion: 2, updatedAt: '2026-10-16T12:10:00Z', pageToken: `ptok_${slug}`,
      versions: [
        { id: 'v1', number: 1, createdAt: '2026-10-16T12:00:00Z', summary: ['Initial layout'], entry: 'index.html', files: Object.keys(v1) },
        { id: 'v2', number: 2, createdAt: '2026-10-16T12:10:00Z', summary: ['Added interactive chart'], entry: 'index.html', files: Object.keys(v2) },
      ], files: structuredClone(v2), snapshots: new Map([['v1', v1], ['v2', v2]]) };
    artifacts.set(`${draft ? 'draft' : 'saved'}:${slug}`, item);
    return item;
  };
  seed('architecture-overview', 'Architecture Overview');
  const find = (args: Record<string, unknown>) => {
    const slug = String(args.slug ?? 'architecture-overview'), draft = Boolean(args.draft);
    return artifacts.get(`${draft ? 'draft' : 'saved'}:${slug}`) ?? seed(slug, slug, draft);
  };
  const snapshot = (item: Artifact, version: unknown): Files => {
    if (version == null || version === '') return item.files;
    const files = item.snapshots.get(String(version));
    if (!files) throw Object.assign(new Error('Requested artifact version does not exist.'), { code: 'invalid_request' });
    return files;
  };
  host.registerHandler('artifact_project_create', async (args) => {
    const title = String(args.title ?? 'Untitled Artifact').trim() || 'Untitled Artifact';
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artifact';
    return ref(seed(slug, title, Boolean(args.draft)));
  });
  host.registerHandler('artifact_project_list', async (args) => ({ artifacts: [...artifacts.values()]
    .filter((item) => item.draft === Boolean(args.draft)).map((item) => ({ ...ref(item), entry: item.entry,
      currentVersion: item.currentVersion, files: Object.keys(item.files), missing: false })) }));
  host.registerHandler('artifact_project_open', async (args) => {
    const item = find(args), files = snapshot(item, args.version_id);
    const chosen = typeof args.version_id === 'string' && args.version_id ? args.version_id : null;
    return structuredClone({ ...ref(item), entry: item.entry, currentVersion: item.currentVersion,
      activeVersionId: chosen ?? item.versions.at(-1)?.id ?? null, servedVersionId: chosen,
      versions: item.versions, files: Object.keys(files), pageToken: item.pageToken });
  });
  host.registerHandler('artifact_project_read_file', async (args) => {
    const path = String(args.path ?? 'index.html'), files = snapshot(find(args), args.version_id);
    if (!Object.hasOwn(files, path)) throw Object.assign(new Error('Requested artifact file does not exist.'), { code: 'invalid_request' });
    return { path, content: files[path] };
  });
  host.registerHandler('artifact_project_rename', async (args) => {
    const item = find(args);
    item.title = String(args.title ?? item.title);
    await host.emit('artifact://renamed', { threadId: String(args.thread_id), artifactId: item.artifactId,
      slug: item.slug, draft: item.draft, title: item.title });
    return ref(item);
  });
  host.registerHandler('artifact_project_publish_draft', async (args) => {
    const slug = String(args.slug ?? 'artifact');
    const item = artifacts.get(`draft:${slug}`) ?? seed(slug, String(args.title ?? slug), false);
    artifacts.delete(`draft:${slug}`); item.draft = false;
    if (typeof args.title === 'string' && args.title.trim()) item.title = args.title.trim();
    item.folder = `artifacts/${item.slug}`; artifacts.set(`saved:${item.slug}`, item); return ref(item);
  });
  host.registerHandler('artifact_project_discard_draft', async (args) => { artifacts.delete(`draft:${String(args.slug ?? '')}`); return null; });
  host.registerHandler('artifact_project_restore', async (args) => {
    const item = find(args), files = structuredClone(snapshot(item, args.version_id));
    const number = item.currentVersion + 1;
    const version: Version = { id: `v${number}`, number, createdAt: '2026-10-16T12:20:00Z',
      summary: [`Restored version ${String(args.version_id).replace(/^v/, '')}`], entry: item.entry, files: Object.keys(files) };
    item.files = files; item.currentVersion = number; item.versions.push(version); item.snapshots.set(version.id, structuredClone(files));
    await host.emit('artifact://updated', { threadId: String(args.thread_id), artifactId: item.artifactId,
      slug: item.slug, draft: item.draft, versionId: version.id });
    return structuredClone(version);
  });
  host.registerHandler('artifact_project_changed_since', async () => ({ artifacts: [] }));
  host.registerHandler('artifact_project_duplicate', async (args) => ref(seed(`${String(args.slug ?? 'artifact')}-copy`, 'Artifact Copy')));
}
