import { expect, it } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

it('returns native byte offsets, previews and cursor fields for large-file search', async () => {
  const host = new PlaywrightTauriHost();
  const path = '/workspace/exec-monorepo/server.log';
  const content = '日本語\nneedle case\nNeedle distinct\n';
  host.state.workspace.files.set(path, { name: 'server.log', path, kind: 'file', content, language: 'plaintext', modifiedAt: 1 });
  try {
    expect(await host.invoke('console', 'search_large_file', { path, query: 'needle', cursor: 0 })).toEqual({
      matches: [{ offset: Buffer.byteLength('日本語\n'), preview: content.replaceAll('\n', ' ') }], nextCursor: null,
    });
  } finally { await host.dispose(); }
});
