import { type SceneNode } from '@exec-studio/scene-graph';
import { type ProjectDoc } from '@exec-studio/sync';
import { LayerTree } from '@exec-studio/sync/layer-tree';
import { readOrderKey, readRoot, readParentEntries, readPage } from '@exec-studio/sync/tree/fields';
import { canonicalJSON, nonDefaultFields, preservedManifestFields } from './canonical';
import { parseManifest, timelineRecordUsesMotion3D, type Manifest } from './schema';
import { pageFilename } from './page-files';
import { MANIFEST_FILE } from './files';
import { hasTimeline, readTimeline, TIMELINE_ROOT_KEY } from './timeline';

const KNOWN_MANIFEST_KEYS = new Set([
  'schema', 'presentation', 'id', 'title', 'createdAt', 'engine', 'root', 'pages', 'variables', 'settings', 'media', 'timeline',
]);

type NodeHeader = Pick<SceneNode, 'id' | 'type' | 'name' | 'source'>;

/** A record map's values in id order, so its saved text is stable across saves. */
export function sortedRecords(map: ProjectDoc['variables']): Record<string, unknown>[] {
  return [...map.values()].map((value) => value.toJSON())
    .sort((a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
}

const nodeFields = (project: ProjectDoc, node: NodeHeader) =>
  nonDefaultFields(node, project.nodes.get(node.id)!);

function pageText(project: ProjectDoc, tree: LayerTree, page: NodeHeader): string {
  const background = page.source.fig.rawNodeFields.backgroundColor;
  const records: Record<string, unknown>[] = [{ t: 'page', id: page.id, name: page.name,
    ...nodeFields(project, page), ...(background !== undefined ? { background } : {}) }];
  const pending = tree.childrenOf(page.id).reverse();
  while (pending.length) {
    const node = nodeRecord(project, pending.pop()!);
    records.push({ t: 'node', id: node.id, type: node.type, name: node.name,
      parent: tree.parentOf(node.id), order: readOrderKey(project.nodes.get(node.id)!) ?? 'a0', ...nodeFields(project, node) });
    pending.push(...tree.childrenOf(node.id).reverse());
  }
  return records.map((record) => canonicalJSON(record)).join('\n') + '\n';
}

export function serializeProject(project: ProjectDoc, old: Manifest | undefined,
  conflicts: ReadonlySet<string>, occupied: Set<string>): Map<string, string> {
  if (project.nodes.size > 100_000) throw new Error('Project node limit exceeded');
  const root = readRoot(project.meta);
  if (!root) throw new Error('Project root is missing');
  const tree = resolveTree(project, root);
  const pages = project.pages.toArray().map((id, index) => {
    const page = nodeRecord(project, id);
    if (!page || page.type !== 'CANVAS') throw new Error('Project page is missing');
    const prior = old?.pages.find((entry) => entry.id === id);
    if (conflicts.has(id) && prior?.name !== page.name) throw new Error('Resolve a page conflict before renaming the page');
    const file = conflicts.has(id) && prior ? prior.file : pageFilename(index, id, page.name, old, occupied);
    return { id, name: page.name, file };
  });
  const timelineValue = hasTimeline(project.doc)
    ? readTimeline(project.doc)
    : !project.doc.share.has(TIMELINE_ROOT_KEY) && old?.timeline !== undefined
      ? old.timeline
      : undefined;
  const metaSchema = project.meta.get('schema');
  const schema = metaSchema === 1 || metaSchema === 3
    ? (timelineRecordUsesMotion3D(timelineValue) ? 3 : 1)
    : metaSchema;
  const manifest = {
    ...preservedManifestFields(old as Record<string, unknown> | undefined, KNOWN_MANIFEST_KEYS),
    schema,
    ...(schema === 2 ? { presentation: 'sketch' } : {}),
    id: project.meta.get('id'), title: project.meta.get('title'),
    createdAt: project.meta.get('createdAt'), engine: 'exec-studio@1', root, pages,
    variables: { collections: sortedRecords(project.collections), variables: sortedRecords(project.variables) },
    settings: project.settings.toJSON(),
    media: [...project.media.values()].map((value) => value.toJSON())
      .sort((a, b) => String(a.hash) < String(b.hash) ? -1 : String(a.hash) > String(b.hash) ? 1 : 0),
    ...(timelineValue !== undefined ? { timeline: timelineValue } : {}),
  };
  const text = canonicalJSON(manifest, true) + '\n';
  parseManifest(text);
  const files = new Map<string, string>();
  for (const page of pages) {
    if (!conflicts.has(page.id)) files.set(page.file, pageText(project, tree, nodeRecord(project, page.id)));
  }
  files.set(MANIFEST_FILE, text);
  return files;
}

function nodeRecord(project: ProjectDoc, id: string): NodeHeader {
  const node = project.nodes.get(id);
  if (!node) throw new Error('Project tree references a missing node');
  return { id, type: node.get('type'), name: node.get('name'), source: node.get('source') } as NodeHeader;
}

/** Use the copied resolver directly; saving does not need renderer caches or graph events. */
function resolveTree(project: ProjectDoc, root: string): LayerTree {
  const pages = project.pages.toArray();
  const tree = new LayerTree({ orphanParentOf(id) {
    if (id === root) return null;
    if (project.nodes.get(id)?.get('type') === 'CANVAS') return root;
    const recorded = project.nodes.get(id);
    const page = recorded && readPage(recorded);
    if (page && pages.includes(page) && tree.parentOf(page) === root) return page;
    return tree.childrenOf(root).find((child) => pages.includes(child)) ?? root;
  } });
  for (const [id, node] of project.nodes) {
    const entries = readParentEntries(node);
    if (!entries) throw new Error('Project tree entries are missing');
    tree.setLayer(id, entries, readOrderKey(node));
  }
  tree.resolve(); tree.resolve();
  const visited = new Set([root]);
  for (const page of pages) {
    if (tree.parentOf(page) !== root || project.nodes.get(page)?.get('type') !== 'CANVAS') {
      throw new Error('Invalid project page tree');
    }
    const pending = [page];
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) throw new Error('Invalid project page membership');
      visited.add(id);
      if (id !== page && (project.nodes.get(id)?.get('type') === 'CANVAS' ||
          readPage(project.nodes.get(id)!) !== page)) throw new Error('Invalid project page membership');
      pending.push(...tree.childrenOf(id));
    }
  }
  if (visited.size !== project.nodes.size) throw new Error('Project nodes must belong to an indexed page');
  return tree;
}
