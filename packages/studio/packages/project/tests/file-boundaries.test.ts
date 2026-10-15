import { chmod, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { atomicWrite, readBytes, readText } from '../src/files';

const faults = vi.hoisted(() => ({
  growingPath: '', directory: '', directoryFailure: '', partialReads: false,
  replacedPath: '', replacement: '',
  requested: [] as number[], consumed: 0, unboundedReads: 0, closes: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: async (file: string, flags: string | number, mode?: number) => {
    const replace = async () => {
      const stage = faults.replacement;
      faults.replacement = '';
      if (stage === 'parent_after_read') {
        const parent = dirname(file);
        await fs.rename(parent, `${parent}.original`);
        await fs.symlink(`${parent}.original`, parent);
      } else {
        await fs.rename(file, `${file}.original`);
        if (stage !== 'delete_after_read') await fs.writeFile(file, 'swapped');
      }
    };
    if (file === faults.replacedPath && faults.replacement === 'before_open') await replace();
    if (file === faults.directory && faults.directoryFailure === 'open') {
      throw Object.assign(new Error('Unsupported directory access'), { code: 'EINVAL' });
    }
    const handle = await fs.open(file, flags, mode);
    if (file === faults.replacedPath && faults.replacement === 'after_open') await replace();
    return new Proxy(handle, { get(target, key) {
      if (key === 'stat' && file === faults.growingPath) return async () => {
        const before = await target.stat();
        await fs.writeFile(file, Buffer.alloc(256, 97));
        return before;
      };
      if (key === 'readFile' && file === faults.growingPath) return async () => {
        faults.unboundedReads++;
        return target.readFile();
      };
      if (key === 'read' && (file === faults.growingPath || file === faults.replacedPath)) {
        return async (buffer: Buffer, offset: number, length: number, position: null) => {
          faults.requested.push(length);
          const result = await target.read(buffer, offset, faults.partialReads ? Math.min(length, 3) : length, position);
          faults.consumed += result.bytesRead;
          if (file === faults.replacedPath && faults.replacement.endsWith('after_read')) await replace();
          return result;
        };
      }
      if (key === 'sync' && file === faults.directory && faults.directoryFailure === 'sync') {
        return async () => { throw Object.assign(new Error('Unsupported directory sync'), { code: 'EINVAL' }); };
      }
      if (key === 'close') return async () => { faults.closes++; await target.close(); };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  } };
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), 'studio-file-boundary-'));
  Object.assign(faults, { growingPath: '', directory: '', directoryFailure: '', partialReads: false,
    replacedPath: '', replacement: '',
    requested: [], consumed: 0, unboundedReads: 0, closes: 0 });
});
afterEach(async () => { vi.restoreAllMocks(); await rm(dir, { recursive: true, force: true }); });

test('replacement preserves existing permissions despite a restrictive umask', async () => {
  const file = join(dir, 'project.json');
  await writeFile(file, 'old');
  await chmod(file, 0o660);
  const previous = process.umask(0o077);
  try {
    expect(await atomicWrite(dir, 'project.json', 'new')).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o660);
    expect(await readFile(file, 'utf8')).toBe('new');
  } finally { process.umask(previous); }
});

test.each(['open', 'sync'])('directory %s failure does not fail a committed replacement', async (failure) => {
  await writeFile(join(dir, 'project.json'), 'old');
  faults.directory = dir; faults.directoryFailure = failure;
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await atomicWrite(dir, 'project.json', 'new')).toBe(true);
  expect(await readFile(join(dir, 'project.json'), 'utf8')).toBe('new');
  expect(warning).toHaveBeenCalledOnce();
});

test.each([false, true])('growth after stat consumes at most limit plus one byte (partial=%s)', async (partial) => {
  faults.growingPath = join(dir, 'page.jsonl'); faults.partialReads = partial;
  await writeFile(faults.growingPath, 'abc');
  await expect(readText(dir, 'page.jsonl', 8)).rejects.toThrow('size limit');
  expect(faults.unboundedReads).toBe(0);
  expect(faults.requested.every((length) => length <= 9)).toBe(true);
  expect(faults.consumed).toBe(9);
  expect(faults.closes).toBe(1);
});

test('exact read limit succeeds and an oversized file fails before reading', async () => {
  await writeFile(join(dir, 'page.jsonl'), '12345678');
  expect(await readText(dir, 'page.jsonl', 8)).toBe('12345678');
  await writeFile(join(dir, 'page.jsonl'), '123456789');
  await expect(readText(dir, 'page.jsonl', 8)).rejects.toThrow('size limit');
  expect(faults.closes).toBe(2);
});

test('malformed UTF-8 closes the file and required missing files fail', async () => {
  await writeFile(join(dir, 'bad.jsonl'), new Uint8Array([0xc3, 0x28]));
  await expect(readText(dir, 'bad.jsonl', 8)).rejects.toThrow();
  expect(faults.closes).toBe(1);
  await expect(readText(dir, 'missing.jsonl', 8)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readText(dir, 'missing.jsonl', 8, true)).toBeUndefined();
});

test('binary reads preserve non-UTF-8 bytes and missing optional files return undefined', async () => {
  const bytes = new Uint8Array([0, 0xc3, 0x28, 255]);
  await writeFile(join(dir, 'binary.bin'), bytes);
  expect(new Uint8Array((await readBytes(dir, 'binary.bin', bytes.length))!)).toEqual(bytes);
  expect(await readBytes(dir, 'missing.bin', 8, true)).toBeUndefined();
  expect(faults.closes).toBe(1);
});

test('symlinked files and directories remain refused for reads and writes', async () => {
  await writeFile(join(dir, 'real.jsonl'), 'keep');
  await symlink(join(dir, 'real.jsonl'), join(dir, 'linked.jsonl'));
  await symlink(dir, join(dir, 'linked-dir'));
  await expect(readText(dir, 'linked.jsonl', 8)).rejects.toThrow('ordinary files');
  await expect(atomicWrite(dir, 'linked.jsonl', 'changed')).rejects.toThrow('ordinary files');
  await expect(readText(dir, 'linked-dir/real.jsonl', 8)).rejects.toThrow('symbolic links');
  await expect(atomicWrite(dir, 'linked-dir/real.jsonl', 'changed')).rejects.toThrow('symbolic links');
  expect(await readFile(join(dir, 'real.jsonl'), 'utf8')).toBe('keep');
});

test.each(['before_open', 'after_open', 'after_read'])('a file replaced %s never returns bytes', async (replacement) => {
  faults.replacedPath = join(dir, 'page.jsonl'); faults.replacement = replacement;
  await writeFile(faults.replacedPath, 'original');
  await expect(readBytes(dir, 'page.jsonl', 32)).rejects.toThrow('changed');
  expect(faults.closes).toBe(1);
  if (replacement !== 'after_read') expect(faults.consumed).toBe(0);
});

test('a symlinked parent introduced during reading never returns bytes from the same inode', async () => {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(dir, 'pages'));
  faults.replacedPath = join(dir, 'pages/page.jsonl'); faults.replacement = 'parent_after_read';
  await writeFile(faults.replacedPath, 'original');
  await expect(readBytes(dir, 'pages/page.jsonl', 32)).rejects.toThrow('symbolic links');
  expect(faults.closes).toBe(1);
});

test('deletion during an optional read fails instead of being treated as an absent file', async () => {
  faults.replacedPath = join(dir, 'page.jsonl'); faults.replacement = 'delete_after_read';
  await writeFile(faults.replacedPath, 'original');
  await expect(readBytes(dir, 'page.jsonl', 32, true)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(faults.closes).toBe(1);
});
