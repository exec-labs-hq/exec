import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { WorkspaceFileSearchControls } from '../WorkspaceFileSearchControls.js';
import { WorkspaceFileSearchResults } from '../WorkspaceFileSearchResults.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('keeps accessible controlled filter controls and scope recovery', async () => {
  const onToggleMatchCase = vi.fn();
  const onClearSearchScope = vi.fn();
  await act(async () => {
    root.render(
      <WorkspaceFileSearchControls
        rootPath="/repo"
        query="app"
        searchScopePath="/repo/src"
        matchCase={false}
        wholeWord={false}
        useRegex={false}
        showFilters
        replaceOpen
        replaceQuery="next"
        includeGlobs="src/**"
        excludeGlobs="*.test.ts"
        searchInputRef={{ current: null }}
        onQueryChange={vi.fn()}
        onToggleMatchCase={onToggleMatchCase}
        onToggleWholeWord={vi.fn()}
        onToggleUseRegex={vi.fn()}
        onToggleShowFilters={vi.fn()}
        onClearSearchScope={onClearSearchScope}
        onToggleReplaceOpen={vi.fn()}
        onReplaceQueryChange={vi.fn()}
        onIncludeGlobsChange={vi.fn()}
        onExcludeGlobsChange={vi.fn()}
      />,
    );
  });

  expect(host.querySelector('[aria-label="Search files"]')?.getAttribute('placeholder')).toBe('Search in src');
  expect(host.querySelector('[aria-label="Replace files"]')).not.toBeNull();
  expect(host.textContent).toContain('files to include');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Match case"]')?.click());
  expect(onToggleMatchCase).toHaveBeenCalledOnce();
  const clear = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Clear');
  await act(async () => clear?.click());
  expect(onClearSearchScope).toHaveBeenCalledOnce();
});

test('keeps result limit copy, selected rows, and file-menu callbacks', async () => {
  const onOpenFile = vi.fn();
  const onFileContextMenu = vi.fn();
  const file = { kind: 'file' as const, name: 'app.ts', path: '/repo/src/app.ts', badge: 'ts' };
  await act(async () => {
    root.render(
      <WorkspaceFileSearchResults
        results={[{ path: file.path, name: file.name, relPath: 'src/app.ts', file }]}
        loading={false}
        error={null}
        limited
        activeFilePath={file.path}
        onOpenFile={onOpenFile}
        onFileContextMenu={onFileContextMenu}
        onFileKeyDown={vi.fn()}
        renderFileIcon={(name) => <span data-file-icon={name} />}
      />,
    );
  });

  expect(host.textContent).toContain('Showing first 500 matching files.');
  const row = host.querySelector<HTMLButtonElement>('button[title="src/app.ts"]');
  expect(row?.className).toContain('bg-accent');
  await act(async () => row?.click());
  expect(onOpenFile).toHaveBeenCalledWith(file);
  await act(async () => row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
  expect(onFileContextMenu).toHaveBeenCalledWith(expect.anything(), file);
});
