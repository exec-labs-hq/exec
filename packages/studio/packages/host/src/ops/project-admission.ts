import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { readText } from '@exec-studio/project/files';
import { MotionImportError } from 'exec-video/motion';
import { HostError } from '../errors';
import { prepareMotionImport } from './motion-import';
import { prepareRenderedMotionImport } from './motion-import-rendered';
import { inspectMotionImport } from './motion-import-inspect';
import { createProject, listProjects } from './project';

export const MAX_CONCURRENT_MOTION_IMPORTS = 2;
const MAX_CONCURRENT_MOTION_INSPECTS = 4;
const MAX_SOURCE_BYTES = 256 * 1024;
const sameFile = (left: BigIntStats, right: BigIntStats) => left.dev === right.dev && left.ino === right.ino;
const IDENTITY_NUMBER = /^[0-9]{1,20}$/;

/** Directory identity captured by the native picker, as decimal strings (u64-safe). */
export interface ImportSourceIdentity { device: string; inode: string }

export function parseImportSourceIdentity(value: unknown): ImportSourceIdentity | undefined {
  if (value === undefined) return undefined;
  const v = value as Partial<ImportSourceIdentity> | null;
  if (!v || typeof v.device !== 'string' || typeof v.inode !== 'string' || !IDENTITY_NUMBER.test(v.device) || !IDENTITY_NUMBER.test(v.inode)) {
    throw new HostError('invalid_arguments', 'Import folder identity is invalid.');
  }
  return { device: v.device, inode: v.inode };
}

const activeImports = new Set<Promise<unknown>>();
const activeInspections = new Set<Promise<unknown>>();

export async function verifyDirectoryIdentity(dir: string, expected?: BigIntStats, claimed?: ImportSourceIdentity): Promise<BigIntStats> {
  const stat = await lstat(dir, { bigint: true }).catch(() => undefined);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
    throw new HostError('invalid_arguments', 'Import folder is missing or is a symbolic link.');
  }
  // Confirm through a descriptor so the checked object is the one a later read would open.
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW).catch(() => undefined);
  if (!handle) throw new HostError('invalid_arguments', 'Import folder is missing or is a symbolic link.');
  let opened: BigIntStats;
  try { opened = await handle.stat({ bigint: true }); } finally { await handle.close(); }
  if (!opened.isDirectory() || !sameFile(opened, stat)) throw new HostError('invalid_arguments', 'Import folder changed during import.');
  if (expected && !sameFile(stat, expected)) {
    throw new HostError('invalid_arguments', 'Import folder changed during import.');
  }
  if (claimed && (stat.dev !== BigInt(claimed.device) || stat.ino !== BigInt(claimed.inode))) {
    throw new HostError('invalid_arguments', 'Import folder changed since it was chosen. Choose it again.');
  }
  return stat;
}

export async function readMotionImportSource(root: string, file: string, rootStat?: BigIntStats): Promise<string> {
  if (rootStat) await verifyDirectoryIdentity(root, rootStat);
  let source: string | undefined;
  try {
    source = await readText(root, file, MAX_SOURCE_BYTES);
  } catch (err) {
    if (err && typeof err === 'object' && 'message' in err && String(err.message).includes('limit')) {
      throw new MotionImportError('unsupported', `Source file ${file} exceeds the 256 KiB limit.`);
    }
    throw new MotionImportError('invalid', `Source file ${file} could not be read.`);
  }
  if (source === undefined) throw new MotionImportError('missing', `Missing import file: ${file}`);
  if (rootStat) await verifyDirectoryIdentity(root, rootStat);
  return source;
}

export function dispatchIsolatedProjectOp(
  op: string,
  args: Record<string, unknown>,
  deadline: number,
  isStopping: () => boolean,
): Promise<unknown> | undefined {
  if (op === 'editor.inspectMotionImport') {
    if (Date.now() > deadline) return Promise.reject(new HostError('timeout', 'The motion import timed out.'));
    if (activeInspections.size >= MAX_CONCURRENT_MOTION_INSPECTS) {
      return Promise.reject(new HostError('busy', 'Too many motion inspections are already in progress. Try again in a moment.'));
    }
    let importSourceIdentity: ImportSourceIdentity | undefined;
    try { importSourceIdentity = parseImportSourceIdentity(args.importSourceIdentity); } catch (error) { return Promise.reject(error); }
    const task = inspectMotionImport({ sourceDirectory: String(args.sourceDirectory ?? ''), ...(importSourceIdentity ? { importSourceIdentity } : {}) }, deadline, isStopping);
    activeInspections.add(task);
    void task.then(() => activeInspections.delete(task), () => activeInspections.delete(task));
    return task;
  }
  if (op !== 'editor.prepareMotionImport' && op !== 'editor.prepareRenderedMotionImport') return undefined;
  if (Date.now() > deadline) {
    return Promise.reject(new HostError('timeout', 'The motion import timed out.'));
  }
  if (activeImports.size >= MAX_CONCURRENT_MOTION_IMPORTS) {
    return Promise.reject(
      new HostError('busy', 'Another motion import is already in progress. Try again in a moment.'),
    );
  }
  const expectedSnapshotHash = typeof args.expectedSnapshotHash === 'string' ? args.expectedSnapshotHash : undefined;
  let importSourceIdentity: ImportSourceIdentity | undefined;
  try {
    if (op === 'editor.prepareMotionImport') importSourceIdentity = parseImportSourceIdentity(args.importSourceIdentity);
  } catch (error) { return Promise.reject(error); }
  const task = op === 'editor.prepareRenderedMotionImport'
    ? prepareRenderedMotionImport(renderedInput(args), deadline, isStopping)
    : prepareMotionImport(
    {
      sourceDirectory: String(args.sourceDirectory ?? ''),
      stageDirectory: String(args.stageDirectory ?? ''),
      ...(expectedSnapshotHash !== undefined ? { expectedSnapshotHash } : {}),
      ...(importSourceIdentity ? { importSourceIdentity } : {}),
    },
    deadline,
    isStopping,
  );
  activeImports.add(task);
  void task.then(
    () => activeImports.delete(task),
    () => activeImports.delete(task),
  );
  return task;
}

export async function drainIsolatedProjectOps(): Promise<void> {
  while (activeImports.size > 0 || activeInspections.size > 0) {
    await Promise.allSettled([...activeImports, ...activeInspections]);
  }
}

function renderedInput(args: Record<string, unknown>): Parameters<typeof prepareRenderedMotionImport>[0] {
  return {
    stageDirectory: args.stageDirectory as string,
    title: args.title as string,
    media: args.media as Record<string, unknown>,
  };
}

function optionalIdentity(args: Record<string, unknown>): { importSourceIdentity?: ImportSourceIdentity } {
  const importSourceIdentity = parseImportSourceIdentity(args.importSourceIdentity);
  return importSourceIdentity ? { importSourceIdentity } : {};
}

export function dispatchProjectAdmission(op: string, args: Record<string, unknown>, deadline: number) {
  switch (op) {
    case 'project.create':
      return createProject(args.projectDir as string, args.title as string, args.imageModel as string | undefined);
    case 'project.list':
      return listProjects(args.dirs as string[]);
    case 'editor.inspectMotionImport':
      return inspectMotionImport({ sourceDirectory: String(args.sourceDirectory ?? ''), ...optionalIdentity(args) }, deadline);
    case 'editor.prepareMotionImport':
      return prepareMotionImport(
        {
          sourceDirectory: String(args.sourceDirectory ?? ''),
          stageDirectory: String(args.stageDirectory ?? ''),
          ...(typeof args.expectedSnapshotHash === 'string' ? { expectedSnapshotHash: args.expectedSnapshotHash } : {}),
          ...optionalIdentity(args),
        },
        deadline,
      );
    case 'editor.prepareRenderedMotionImport':
      return prepareRenderedMotionImport(renderedInput(args), deadline);
    default:
      return undefined;
  }
}
