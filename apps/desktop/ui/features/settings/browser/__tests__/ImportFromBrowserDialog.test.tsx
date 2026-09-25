import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ImportFromBrowserDialog } from '../components/ImportFromBrowserDialog.js';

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

test('offers cookies, passwords, and history (no extensions) and imports all three by default', async () => {
  const onImport = vi.fn();
  await act(async () => {
    root.render(
      <ImportFromBrowserDialog
        open
        sources={[{
          id: 'chrome',
          name: 'Chrome',
          available: true,
          reason: null,
          profiles: [{ id: 'Default', name: 'Default', email: null, picture: null, path: '/p', cookieCount: 1 }],
        }]}
        loadingSources={false}
        sourcesError={null}
        selectedProfilePath="/p"
        onSelect={vi.fn()}
        importing={false}
        importError={null}
        onCancel={vi.fn()}
        onImport={onImport}
      />,
    );
  });
  const text = document.body.textContent ?? '';
  expect(text).toContain('Saved passwords');
  expect(text).toContain('Browsing history');
  expect(text).not.toContain('Extensions');

  const importButton = Array.from(document.body.querySelectorAll('button')).find((button) => button.textContent === 'Import')!;
  await act(async () => importButton.click());

  expect(onImport).toHaveBeenCalledWith({ cookies: true, passwords: true, history: true });
});
