import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveStudioHostDir } from '../fixtures/global-setup.js';
import { spawnStudioChild, type ActiveChild } from './studio-child.js';

export interface StudioProjectRecord {
  projectId: string; slug: string; title: string; draft: boolean; editor?: boolean;
  threadId: string; projectDir: string; wiringDir: string;
}

export class StudioHostAdapter {
  private rootDir: string | null = null;
  private blobDir: string | null = null;
  private child: ActiveChild | null = null;
  private readonly children = new Set<ActiveChild>();
  private starting: Promise<ActiveChild> | null = null;
  private initRootsPromise: Promise<{ rootDir: string; blobDir: string }> | null = null;
  private disposed = false;
  private generation = 0;
  private restarting: Promise<void> | null = null;
  private disposal: Promise<void> | null = null;
  private catalogChange: { gate: Promise<void>; confirm: () => void; fail: (error: unknown) => void } | null = null;
  readonly projectsBySlug = new Map<string, StudioProjectRecord>();
  readonly projectsById = new Map<string, StudioProjectRecord>();
  clipboardHtml: string | null = null;
  defaultImageModel: string | null = 'google/gemini-2.5-flash-image';

  constructor(
    private readonly emitEvent: (event: string, payload: unknown) => Promise<void>,
    private readonly studioHostDir: string = resolveStudioHostDir(),
  ) {}

  holdCatalogChange() {
    if (this.catalogChange) throw new Error('A Canvas catalog event is already held');
    let release!: () => void;
    let confirm!: () => void;
    let fail!: (error: unknown) => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const delivered = new Promise<void>((resolve, reject) => { confirm = resolve; fail = reject; });
    void delivered.catch(() => undefined);
    this.catalogChange = { gate, confirm, fail };
    return { release, delivered };
  }

  async ensureRoot(): Promise<{ rootDir: string; blobDir: string }> {
    if (this.disposed) throw new Error('Studio adapter is disposed');
    if (this.rootDir && this.blobDir) return { rootDir: this.rootDir, blobDir: this.blobDir };
    if (!this.initRootsPromise) {
      this.initRootsPromise = (async () => {
        const created = await realpath(await mkdtemp(join(tmpdir(), 'exec-e2e-studio-')));
        try {
          const blobs = join(created, 'blobs');
          await mkdir(blobs, { recursive: true });
          if (this.disposed) throw new Error('Studio adapter is disposed');
          this.rootDir = created;
          this.blobDir = blobs;
          return { rootDir: created, blobDir: blobs };
        } catch (error) {
          await rm(created, { recursive: true, force: true });
          throw error;
        }
      })().finally(() => { this.initRootsPromise = null; });
    }
    return this.initRootsPromise;
  }

  private async forwardChildEvent(name: string, data: Record<string, unknown>): Promise<void> {
    if (name === 'sync.update') await this.emitEvent('studio://sync', data);
    else if (name === 'history.changed') await this.emitEvent('studio://history', data);
    else if (name === 'project.conflict') await this.emitEvent('studio://conflict', data);
    else if (name === 'project.saved') await this.emitEvent('studio://saved', { projectId: data.projectId, at: data.at });
    else if (name === 'project.catalogChanged') {
      const project = this.projectsById.get(String(data.projectId));
      if (project) {
        const payload = { threadId: project.threadId };
        const held = this.catalogChange;
        if (held) {
          this.catalogChange = null;
          // A held notification must still let the child deliver command replies.
          void held.gate.then(() => {
            if (!this.disposed) return this.emitEvent('studio://catalog-changed', payload);
          }).then(held.confirm, held.fail);
        } else await this.emitEvent('studio://catalog-changed', payload);
      }
    } else if (name === 'project.saveFailed') {
      await this.emitEvent('studio://save-failed', { projectId: data.projectId, message: 'Canvas could not save this change. Your edit is still available.' });
    } else if (name === 'generation.changed') await this.emitEvent('studio://generation', data);
    else if (name === 'run.changed') await this.emitEvent('studio://run', data);
  }
  async ensureChild(): Promise<ActiveChild> {
    if (this.disposed) throw new Error('Studio adapter is disposed');
    if (this.restarting) await this.restarting;
    return this.ensureProcess();
  }

  private async ensureProcess(): Promise<ActiveChild> {
    if (this.disposed) throw new Error('Studio adapter is disposed');
    if (this.starting) return this.starting;
    if (this.child) return this.child;
    const generation = this.generation;
    const startup = (async () => {
      const { blobDir } = await this.ensureRoot();
      if (this.disposed || generation !== this.generation) throw new Error('Studio startup was cancelled');
      const spawned = spawnStudioChild(this.studioHostDir, blobDir, async (name, data) => {
        if (!this.disposed && generation === this.generation) await this.forwardChildEvent(name, data);
      });
      this.child = spawned;
      this.children.add(spawned);
      void spawned.exited.then(() => { if (this.child === spawned) this.child = null; });
      void spawned.settled.then(() => this.children.delete(spawned));
      try {
        await spawned.ready;
        if (this.disposed || generation !== this.generation) throw new Error('Studio startup was cancelled');
        return spawned;
      } catch (error) {
        spawned.kill();
        await spawned.exited;
        await spawned.settled;
        if (this.child === spawned) this.child = null;
        throw error;
      }
    })();
    this.starting = startup;
    void startup.finally(() => { if (this.starting === startup) this.starting = null; }).catch(() => undefined);
    return startup;
  }
  async call(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return (await this.ensureChild()).request(op, args);
  }

  get generationToken(): number { return this.generation; }

  /** Provider completion cannot cross a restart or revive a disposed adapter. */
  async callAtGeneration(generation: number, op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.disposed || generation !== this.generation) return {};
    const child = await this.ensureChild();
    if (this.disposed || generation !== this.generation) return {};
    return child.request(op, args);
  }

  private async retire(forceKill = false): Promise<void> {
    const starting = this.starting;
    this.child = null;
    await Promise.all([...this.children].map(async (child) => {
      if (starting || forceKill) child.kill();
      else await child.shutdown();
      await child.exited;
      await child.settled;
    }));
    await starting?.catch(() => undefined);
  }

  async restartHost(options: { forceKill?: boolean } = {}): Promise<void> {
    if (this.disposed) throw new Error('Studio adapter is disposed');
    if (this.restarting) return this.restarting;
    const generation = ++this.generation;
    const restart = (async () => {
      await this.emitEvent('studio://host', { state: 'restarting' });
      await this.retire(options.forceKill === true);
      await this.ensureProcess();
      if (this.disposed || generation !== this.generation) throw new Error('Studio restart was cancelled');
      await this.emitEvent('studio://host', { state: 'ready' });
    })();
    this.restarting = restart;
    try { await restart; } finally { if (this.restarting === restart) this.restarting = null; }
  }

  async resolveMediaBytes(projectId: string, hash: string, ext: string): Promise<Buffer | null> {
    const project = this.projectsById.get(projectId);
    if (!project) return null;
    const candidate = join(project.projectDir, 'media', hash.slice(0, 2), `${hash}.${ext}`);
    if (!existsSync(candidate)) return null;
    return readFile(candidate);
  }

  async moveDraftToSaved(record: StudioProjectRecord, nextSlug: string): Promise<string> {
    const { rootDir } = await this.ensureRoot();
    const surfaceFolder = record.editor ? 'editor' : 'canvases';
    const targetDir = join(rootDir, surfaceFolder, nextSlug);
    await mkdir(join(rootDir, surfaceFolder), { recursive: true });
    await rename(record.projectDir, targetDir);
    const wiringDir = record.editor
      ? join(rootDir, '.exec', 'editor', nextSlug)
      : join(rootDir, '.exec', 'design', surfaceFolder, nextSlug);
    await mkdir(dirname(wiringDir), { recursive: true });
    if (existsSync(record.wiringDir)) await rename(record.wiringDir, wiringDir);
    else await mkdir(wiringDir, { recursive: true });
    record.wiringDir = wiringDir;
    return targetDir;
  }

  async dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    this.generation++;
    this.disposal = (async () => {
      await this.retire();
      await this.restarting?.catch(() => undefined);
      await this.initRootsPromise?.catch(() => undefined);
      if (this.rootDir) {
        const dir = this.rootDir;
        this.rootDir = null;
        this.blobDir = null;
        await rm(dir, { recursive: true, force: true });
      }
    })();
    return this.disposal;
  }
}
