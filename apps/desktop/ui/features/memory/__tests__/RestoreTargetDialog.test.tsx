import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RestoreTargetDialog } from '../components/RestoreTargetDialog.js';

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

describe('RestoreTargetDialog', () => {
  it('uses the archived-memory recovery copy', async () => {
    await act(async () => {
      root.render(<RestoreTargetDialog isOpen targetTitle="Use pnpm" targetArchivedAt={1_710_000_000} onRestore={() => {}} onKeepArchived={() => {}} onDismiss={() => {}} />);
    });

    expect(host.textContent).toContain('You archived something similar');
    expect(host.textContent).toContain('Use pnpm');
    expect(host.textContent).toContain('Keep archived');
  });
});
