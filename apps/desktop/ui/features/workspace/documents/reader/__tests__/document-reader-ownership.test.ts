import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

test('the final reader owns its router and direct view leaves', () => {
  const readerSources = [
    '../DocumentView.tsx',
    '../components/DocumentBody.tsx',
    '../components/DocumentChrome.tsx',
    '../components/DocumentChromeMenu.tsx',
    '../components/ImageDocumentView.tsx',
    '../hooks/useDocumentCapability.ts',
  ].map(source).join('\n');
  const adapter = source('../../../components/WorkspaceTabContentAdapter.tsx');

  expect(readerSources).not.toMatch(/console\//);
  expect(adapter).toMatch(/from '\.\.\/documents\/reader\/public\.js'/);
  expect(adapter).not.toMatch(/console\/editor\/document\/DocumentView/);
});

test('the reader keeps native document routing, shortcut, and notice branches', () => {
  const reader = source('../DocumentView.tsx');
  const body = source('../components/DocumentBody.tsx');
  const capability = source('../hooks/useDocumentCapability.ts');

  expect(reader).toMatch(/event\.key === 'f' && \(event\.metaKey \|\| event\.ctrlKey\)/);
  expect(reader).toMatch(/onToggleThumbnails=\{isPdf \? \(\) => setThumbnailsOpen/);
  expect(body).toMatch(/opened\.viewerKind === 'pdf'/);
  expect(body).toMatch(/opened\.viewerKind === 'image'/);
  expect(body).toMatch(/oversizeText \|\| overLimit \? 'tooLarge' : 'unsupportedFormat'/);
  expect(capability).toMatch(/void closeDocument\(source\.capabilityId\)/);
  expect(capability).toMatch(/if \(capabilityId\) void closeDocument\(capabilityId\)/);
});
