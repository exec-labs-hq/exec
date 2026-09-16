import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains file, Markdown, range, and search values', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(123);
  const content = await import('../content.js');
  const path = '/mock/exec/constants.ts';
  const file = await content.readWorkspaceFile(path);

  await expect(content.getFileMetadata(path)).resolves.toEqual({
    path,
    name: 'constants.ts',
    size: file.content.length,
    modifiedAt: 123,
    language: 'typescript',
    contentKind: 'text',
    mode: 'editable',
  });
  expect(file).toEqual({ content: expect.stringContaining('APP_NAME'), language: 'typescript', readOnly: false });
  await expect(content.createMarkdownWorkspaceFile('t-ide', 'Notes', '# Body')).resolves.toEqual({
    path: '/mock/.exec-threads/p-exec/t-ide/Notes.md',
    name: 'Notes.md',
    size: 6,
    modifiedAt: 123,
    language: 'markdown',
    contentKind: 'text',
    mode: 'editable',
  });
  await expect(content.createMarkdownWorkspaceFile('missing', 'Notes', '')).rejects.toThrow(
    'The active workspace is unavailable.',
  );
  await expect(content.renameMarkdownWorkspaceFile('t-ide', '/repo/Notes.md', 'Renamed')).resolves.toEqual({
    path: '/repo/Renamed.md',
    name: 'Renamed.md',
    size: 0,
    modifiedAt: 123,
    language: 'markdown',
    contentKind: 'text',
    mode: 'editable',
  });
  await expect(content.restoreMarkdownWorkspaceFile('t-ide', path, 'restored')).resolves.toMatchObject({
    path,
    name: 'constants.ts',
  });
  await expect(content.readWorkspaceFileRange(path, 16)).resolves.toEqual({
    offset: 16,
    nextOffset: 16,
    content: '',
    eof: true,
  });
  await expect(content.searchLargeWorkspaceFile(path, 'APP_NAME')).resolves.toEqual({ matches: [] });
  await expect(content.writeWorkspaceFile(path, 'updated')).resolves.toMatchObject({ path, name: 'constants.ts' });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native content calls preserve limits, defaults, and optimistic-write payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const content = await import('../content.js');
  const path = '/repo/Notes.md';

  await content.getFileMetadata(path);
  await content.readWorkspaceFile(path);
  await content.createMarkdownWorkspaceFile('thread_1', 'Notes', '# Body');
  await content.renameMarkdownWorkspaceFile('thread_1', path, 'Renamed');
  await content.restoreMarkdownWorkspaceFile('thread_1', path, '# Restored');
  await content.readWorkspaceFileRange(path, 16);
  await content.searchLargeWorkspaceFile(path, 'Body');
  await content.writeWorkspaceFile(path, '# Updated');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['get_file_metadata', { path }],
    ['read_file', { path }],
    ['create_markdown_file', { thread_id: 'thread_1', title: 'Notes', content: '# Body' }],
    ['rename_markdown_file', { thread_id: 'thread_1', path, title: 'Renamed' }],
    ['restore_markdown_file', { thread_id: 'thread_1', path, content: '# Restored' }],
    ['read_file_range', { path, offset: 16, max_bytes: 512 * 1024 }],
    ['search_large_file', { path, query: 'Body', cursor: 0, limit: 50 }],
    ['write_file', { path, content: '# Updated', expected_modified_at: undefined }],
  ]);
});
