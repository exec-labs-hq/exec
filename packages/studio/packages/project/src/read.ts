import { createDefaultNode, deserializeInstanceOverrideState, type NodeType, type SceneNode } from '@exec-studio/scene-graph';
import { createProjectDoc, type ProjectDoc } from '@exec-studio/sync';
import { encodeNodeForYjs } from '@exec-studio/sync/codec';
import { claimRoot, markTreeFormat, writeOrderKey, writePage, writeParentEntry, writeRootEntries } from '@exec-studio/sync/tree/fields';
import * as Y from 'yjs';
import { decodeCanonical } from './canonical';
import { hashBytes, hasConflict, MANIFEST_FILE, MAX_LOG_BYTES, MAX_MANIFEST_BYTES, readText } from './files';
import { jsonRecord, parseManifest, requiredOrderKey, requiredString, timelineRecordUsesMotion3D, type Manifest } from './schema';
import { applyTimelineState } from './timeline';
import { validate, type Timeline } from 'exec-video/model';

export interface ProjectRead {
  project: ProjectDoc;
  legacyManifest: boolean;
  conflicts: { pageId: string; file: string }[];
  fileHashes: Record<string, string>;
}

const types = new Set<NodeType>(['CANVAS', 'FRAME', 'RECTANGLE', 'ROUNDED_RECTANGLE',
  'ELLIPSE', 'TEXT', 'LINE', 'STAR', 'POLYGON', 'VECTOR', 'BOOLEAN_OPERATION', 'GROUP',
  'SECTION', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'CONNECTOR', 'SHAPE_WITH_TEXT']);

function addNode(project: ProjectDoc, record: Record<string, unknown>, pageId: string, rootId: string): void {
  const id = requiredString(record.id);
  if (project.nodes.has(id)) throw new Error('Duplicate project node');
  const type = record.t === 'page' ? 'CANVAS' : record.type;
  if ((record.t === 'page' && record.type !== undefined && record.type !== 'CANVAS') ||
      (record.t === 'node' && type === 'CANVAS')) throw new Error('Invalid project page type');
  if (!types.has(type as NodeType)) throw new Error('Invalid project node type');
  const { t: _tag, parent, order, background, ...props } = decodeCanonical(record) as Record<string, unknown>;
  if (props.instanceOverrides !== undefined) props.instanceOverrides = deserializeInstanceOverrideState(props.instanceOverrides);
  const node = createDefaultNode(() => id, type as NodeType, { ...props, id, type } as Partial<SceneNode>);
  if (background !== undefined) node.source.fig.rawNodeFields.backgroundColor = background;
  const map = new Y.Map<unknown>(Object.entries(encodeNodeForYjs(node)));
  project.nodes.set(id, map);
  writeParentEntry(map, record.t === 'page' ? rootId : requiredString(parent), 0);
  writeOrderKey(map, record.t === 'page' ? requiredOrderKey(order ?? 'a0') : requiredOrderKey(order));
  writePage(map, pageId);
}

export function populateRecords(target: Y.Map<Y.Map<unknown>>, records: Record<string, unknown>[]): void {
  for (const record of records) {
    const id = requiredString(record.id);
    if (target.has(id)) throw new Error('Duplicate project record');
    target.set(id, new Y.Map(Object.entries(decodeCanonical(record) as Record<string, unknown>)));
  }
}

function initialize(manifest: Manifest): ProjectDoc {
  const project = createProjectDoc(manifest);
  project.doc.transact(() => {
    const root = createDefaultNode(() => manifest.root, 'FRAME', { name: 'Document', width: 0, height: 0 });
    const map = new Y.Map<unknown>(Object.entries(encodeNodeForYjs(root)));
    project.nodes.set(root.id, map);
    writeRootEntries(map); claimRoot(project.meta, root.id); markTreeFormat(project.meta);
    project.pages.insert(0, manifest.pages.map((page) => page.id));
    project.settings.clear();
    for (const [key, value] of Object.entries(decodeCanonical(manifest.settings) as object)) project.settings.set(key, value);
    populateRecords(project.variables, manifest.variables.variables);
    populateRecords(project.collections, manifest.variables.collections);
    for (const media of manifest.media) {
      project.media.set(
        media.hash,
        new Y.Map(Object.entries(media).filter(([, value]) => value !== undefined)),
      );
    }
    let hasMotion3dClips = false;
    if (manifest.timeline !== undefined) {
      const decoded = decodeCanonical(manifest.timeline) as Timeline;
      if (
        !decoded?.settings ||
        !Array.isArray(decoded.tracks) ||
        !Array.isArray(decoded.clips) ||
        validate(decoded).length > 0
      ) {
        throw new Error('Invalid project timeline');
      }
      hasMotion3dClips = timelineRecordUsesMotion3D(decoded);
      applyTimelineState(project.doc, decoded);
    }
    if (hasMotion3dClips && manifest.schema === 2) throw new Error('Sketch projects cannot contain 3D scenes');
    project.meta.set('schema', hasMotion3dClips ? 3 : manifest.schema);
  });
  return project;
}

export async function readProject(dir: string, options?: {
  beforeRead?: () => Promise<void>;
  maxTextBytes?: number;
}): Promise<ProjectRead> {
  let remaining = options?.maxTextBytes ?? Infinity;
  const read = async (file: string, limit: number) => {
    await options?.beforeRead?.();
    const text = (await readText(dir, file, Math.min(limit, remaining)))!;
    remaining -= Buffer.byteLength(text);
    return text;
  };
  const manifestText = await read(MANIFEST_FILE, MAX_MANIFEST_BYTES);
  const manifest = parseManifest(manifestText!);
  const project = initialize(manifest);
  const conflicts: ProjectRead['conflicts'] = [];
  const fileHashes: Record<string, string> = { [MANIFEST_FILE]: hashBytes(manifestText!) };
  try {
    for (const [index, page] of manifest.pages.entries()) {
      const text = await read(page.file, MAX_LOG_BYTES);
      fileHashes[page.file] = hashBytes(text);
      const lines = text.split('\n').filter((line) => line.trim());
      if (hasConflict(text)) {
        conflicts.push({ pageId: page.id, file: page.file });
        addNode(project, { t: 'page', id: page.id, name: page.name, order: String(index).padStart(6, '0') }, page.id, manifest.root);
        continue;
      }
      if (lines.length === 0 || project.nodes.size + lines.length > 100_000) throw new Error('Invalid project page size');
      project.doc.transact(() => {
        for (const [lineIndex, line] of lines.entries()) {
          if (Buffer.byteLength(line) > 1024 * 1024) throw new Error('Project node exceeds its size limit');
          const record = jsonRecord(line);
          if (lineIndex === 0) {
            if (record.t !== 'page' || record.id !== page.id || record.name !== page.name) throw new Error('Project page does not match its manifest');
            if (record.order !== undefined) requiredOrderKey(record.order);
            record.order = String(index).padStart(6, '0');
          } else if (record.t !== 'node') throw new Error('Invalid project node record');
          addNode(project, record, page.id, manifest.root);
        }
      });
    }
    validateParents(project);
    return { project, legacyManifest: manifest.schema === 2, conflicts, fileHashes };
  } catch (error) { project.doc.destroy(); throw error; }
}

function validateParents(project: ProjectDoc): void {
  const parents = new Map<string, string>();
  const pages = new Set(project.pages.toArray());
  for (const [id, node] of project.nodes) {
    const entries = node.get('parents');
    if (!(entries instanceof Y.Map)) throw new Error('Invalid project tree');
    const parent = [...entries.keys()][0];
    if (parent) {
      if (!project.nodes.has(parent)) throw new Error('Project node parent is missing');
      const parentNode = project.nodes.get(parent)!;
      const isPage = pages.has(id);
      if ((isPage && parent !== project.meta.get('root')) || (!isPage &&
          (parent === project.meta.get('root') || parentNode.get('page') !== node.get('page')))) {
        throw new Error('Project node must belong to its indexed page');
      }
      parents.set(id, parent);
    }
  }
  const completed = new Set<string>();
  for (const id of parents.keys()) {
    const path = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor && !completed.has(cursor)) {
      if (path.has(cursor)) throw new Error('Project node tree contains a cycle');
      path.add(cursor); cursor = parents.get(cursor);
    }
    for (const item of path) completed.add(item);
  }
}
