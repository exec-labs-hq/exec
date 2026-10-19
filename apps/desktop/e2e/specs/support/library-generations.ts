import { deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import type { PlaywrightTauriHost } from '../../host/tauri-host.js';

export interface GenerationFixture {
  id: string;
  name: string;
  path: string;
  relativePath: string;
  updatedAt: number;
  draft: boolean;
  threadId: string;
  canvasId: string;
}

/** A real landscape PNG with a gradient sky, sun and hills, rather than a broken image placeholder. */
function landscapePng(): Buffer {
  const width = 640, height = 360;
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      const sun = (x - 470) ** 2 + (y - 100) ** 2 < 38 ** 2;
      const hill = y > 235 + 35 * Math.sin(x / 100);
      const foreground = y > 300 + 25 * Math.cos(x / 80);
      const color = foreground ? [20, 60, 65] : hill ? [45, 110, 105] : sun ? [255, 220, 150]
        : [90 + y / 4, 150 + y / 8, 190 + y / 10];
      for (let channel = 0; channel < 3; channel++) pixels[offset + channel] = color[channel]!;
    }
  }
  const chunk = (name: string, data: Buffer): Buffer => {
    const type = Buffer.from(name), payload = Buffer.concat([type, data]);
    let crc = 0xffffffff;
    for (const byte of payload) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, payload, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

export function seedGenerations(host: PlaywrightTauriHost): GenerationFixture[] {
  const { workspace } = host.state;
  workspace.repositories.push({
    ...workspace.repositories[0]!, id: 'generation-repo', name: 'Beacon', path: '/workspace/beacon',
  });
  workspace.threads.push({
    ...workspace.threads[0]!, id: 'generation-thread', repositoryId: 'generation-repo',
    title: 'Beacon workspace', worktreePath: '/workspace/beacon/checkout',
  });
  const main = workspace.threads.find(thread => thread.id === 'wt-main')!;
  const records = [
    { thread: main, name: 'coastal-sunrise.png', draft: false },
    { thread: main, name: 'coastal-study.png', draft: true },
    { thread: workspace.threads.at(-1)!, name: 'mountain-poster.png', draft: false },
  ].map(({ thread, name, draft }, index) => {
    const hash = String(index + 1).repeat(40);
    const relativePath = `canvases/landscape/media/${hash.slice(0, 2)}/${hash}.png`;
    const path = draft ? `/exec/drafts/${thread.repositoryId}/${thread.id}/${relativePath}`
      : `${thread.worktreePath}/${relativePath}`;
    const record = { id: `generation-${index}`, name, path, relativePath,
      updatedAt: host.state.nowMs - index * 1000, draft, threadId: thread.id,
      canvasId: `landscape-${thread.id}` };
    workspace.files.set(path, { name, path, kind: 'file', content: '', language: 'plaintext', modifiedAt: record.updatedAt });
    return record;
  });
  host.overrideCommand('library_list_generations', args => ({
    generations: records.filter(record => {
      const thread = workspace.threads.find(value => value.id === record.threadId)!;
      return args.repository_id === thread.repositoryId && (args.thread_id == null
        ? !record.draft && record.path.startsWith(`${workspace.repositories.find(repo => repo.id === thread.repositoryId)!.path}/`)
        : args.thread_id === record.threadId);
    }), truncated: false, unavailable: false,
  }));
  return records;
}

export async function installGenerationImages(page: Page, host: PlaywrightTauriHost, records: GenerationFixture[]): Promise<void> {
  const bytes = landscapePng();
  const capabilities = new Map(records.map((record, index) => [(index + 1).toString(16).repeat(48), record]));
  host.overrideCommand('get_file_metadata', args => {
    const record = records.find(value => value.path === args.path);
    if (!record) throw new Error('Unexpected generation metadata request');
    return { path: record.path, name: record.name, size: bytes.length, modifiedAt: record.updatedAt,
      language: 'plaintext', contentKind: 'binary', mode: 'binary' };
  });
  host.overrideCommand('open_document', args => {
    const entry = [...capabilities].find(([, record]) => record.path === args.path);
    if (!entry) throw new Error('Unexpected generation document request');
    return { capabilityId: entry[0], name: entry[1].name, size: bytes.length,
      format: { kind: 'png', extension: 'png' }, viewerKind: 'image', sizeLimit: 50 * 1024 * 1024 };
  });
  // Browsers cannot register exec-doc. Adapt only the opaque URL; the image decoder remains real.
  await page.addInitScript(() => {
    const adapt = (value: string) => value.startsWith('exec-doc://')
      ? `/__e2e_generation__/${value.slice('exec-doc://'.length)}` : value;
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => nativeFetch(typeof input === 'string' ? adapt(input) : input, init);
    const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      ...descriptor, set(value: string) { descriptor.set!.call(this, adapt(value)); },
    });
    const setAttribute = HTMLImageElement.prototype.setAttribute;
    HTMLImageElement.prototype.setAttribute = function (name, value) {
      setAttribute.call(this, name, name === 'src' ? adapt(value) : value);
    };
  });
  await page.route('**/__e2e_generation__/**', async route => {
    const capability = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '');
    const start = Number(range?.[1] ?? 0), end = Math.min(Number(range?.[2] ?? bytes.length - 1), bytes.length - 1);
    await route.fulfill(capabilities.has(capability)
      ? { status: range ? 206 : 200, contentType: 'image/png', body: bytes.subarray(start, end + 1),
          headers: range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {} }
      : { status: 403, body: '' });
  });
}
