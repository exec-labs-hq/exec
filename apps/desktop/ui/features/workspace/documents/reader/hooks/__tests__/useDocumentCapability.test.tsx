import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { DocumentSource } from '../../../../../../entities/workspace/model/documents.js';
import { useDocumentCapability } from '../useDocumentCapability.js';

const mocks = vi.hoisted(() => ({ closeDocument: vi.fn(), openDocument: vi.fn() }));

vi.mock('../../../../../../platform/tauri/documents.js', () => ({
  closeDocument: mocks.closeDocument,
  openDocument: mocks.openDocument,
}));

let host: HTMLDivElement;
let root: Root;
let mounted = false;
let current: ReturnType<typeof useDocumentCapability> | null = null;

const source = (capabilityId: string): DocumentSource => ({
  capabilityId,
  name: 'report.pdf',
  size: 42,
  format: { kind: 'pdf' },
  viewerKind: 'pdf',
  sizeLimit: 50,
});

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve: (value: T) => resolve(value) };
}

function Probe({ path }: { path: string }): React.JSX.Element {
  current = useDocumentCapability(path);
  return <span>{current.state.phase}</span>;
}

async function render(path: string): Promise<void> {
  await act(async () => {
    root.render(<Probe path={path} />);
    mounted = true;
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  current = null;
  mounted = false;
  mocks.closeDocument.mockResolvedValue(undefined);
  vi.clearAllMocks();
});

afterEach(async () => {
  if (mounted) await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

test('releases the opened capability when its reader unmounts', async () => {
  mocks.openDocument.mockResolvedValue(source('capability_1'));
  await render('/workspace/report.pdf');
  await act(async () => { await Promise.resolve(); });

  expect(mocks.openDocument).toHaveBeenCalledWith('/workspace/report.pdf');
  expect(current?.state).toEqual({ phase: 'open', source: source('capability_1') });

  await act(async () => root.unmount());
  mounted = false;
  expect(mocks.closeDocument).toHaveBeenCalledWith('capability_1');
});

test('closes a late capability after the pane has moved to another path', async () => {
  const first = deferred<DocumentSource>();
  const second = deferred<DocumentSource>();
  mocks.openDocument.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await render('/workspace/first.pdf');
  await render('/workspace/second.pdf');

  await act(async () => { first.resolve(source('late_capability')); await Promise.resolve(); });

  expect(mocks.closeDocument).toHaveBeenCalledWith('late_capability');
  expect(current?.state).toEqual({ phase: 'opening' });
});

test('a personal result is opened by identity with an empty path', async () => {
  mocks.openDocument.mockResolvedValue(source('cap-personal'));
  const personal = { thread_id: 't', resource_id: 'file_1', claim: null };
  function PersonalProbe(): React.JSX.Element {
    current = useDocumentCapability('', personal);
    return <span>{current.state.phase}</span>;
  }
  const el = document.createElement('div');
  const r = createRoot(el);
  await act(async () => r.render(<PersonalProbe />));
  expect(mocks.openDocument).toHaveBeenCalledWith('', undefined, personal);
  await act(async () => r.unmount());
});
