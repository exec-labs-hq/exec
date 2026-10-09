import { beforeEach, expect, test, vi } from 'vitest';
import type { FileMetadata } from '../../../../../entities/workspace/model/file-metadata.js';

const native = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../../../../platform/tauri/files/content.js', () => ({ createMarkdownWorkspaceFile: native.create }));

import { createMarkdownWithFreeName, MAX_NAME_ATTEMPTS } from '../create-markdown-file.js';

const taken = { code: 'name_taken', message: 'x', retryable: false };
const created = (name: string): FileMetadata => ({
  path: `/worktree/${name}`, name, size: 0, modifiedAt: 1, language: 'markdown', contentKind: 'text', mode: 'editable',
});

beforeEach(() => { native.create.mockReset(); });

test('a free name is used as asked, with no retry', async () => {
  native.create.mockResolvedValueOnce(created('untitled.md'));
  await expect(createMarkdownWithFreeName('thread', 'untitled.md', 'body')).resolves.toMatchObject({ name: 'untitled.md' });
  expect(native.create).toHaveBeenCalledOnce();
});

test('taken names are skipped in order until a free one is created', async () => {
  native.create.mockRejectedValueOnce(taken).mockRejectedValueOnce(taken).mockResolvedValueOnce(created('untitled-3.md'));
  await expect(createMarkdownWithFreeName('thread', 'untitled.md', 'body')).resolves.toMatchObject({ name: 'untitled-3.md' });
  expect(native.create.mock.calls.map((call) => call[1])).toEqual(['untitled.md', 'untitled-2.md', 'untitled-3.md']);
  expect(native.create.mock.calls.every((call) => call[2] === 'body')).toBe(true);
});

test('any other failure is reported at once and never retried under another name', async () => {
  const denied = { code: 'fs_error', message: 'x', retryable: false };
  native.create.mockRejectedValueOnce(denied);
  await expect(createMarkdownWithFreeName('thread', 'untitled.md', '')).rejects.toBe(denied);
  expect(native.create).toHaveBeenCalledOnce();
});

test('the search is bounded and then reports the collision', async () => {
  native.create.mockImplementation(() => Promise.reject(taken));
  await expect(createMarkdownWithFreeName('thread', 'untitled.md', '')).rejects.toBe(taken);
  expect(native.create).toHaveBeenCalledTimes(MAX_NAME_ATTEMPTS);
});
