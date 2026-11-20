import { describe, expect, test } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import type { FakePersonalChat } from '../host/personal-resource-handlers.js';
import { COMMAND_INVENTORY_MAP } from './command-map.js';

const claim = { workerId: 'w1', generation: 1, reportRevision: 2 };
const wire = { worker_id: 'w1', generation: 1, report_revision: 2 };

function chat(access: 'edit' | 'read_only' = 'edit'): FakePersonalChat {
  return {
    access,
    manifests: [{ resourceId: 'art_1', kind: 'artifact', title: 'Plan', slug: 'plan' }],
    files: [
      { resourceId: 'file_task', kind: 'document', title: 'report.md', content: 'hello', modifiedAt: 5 },
      { resourceId: 'file_declared', kind: 'file', title: 'data.csv', content: 'a,b', modifiedAt: 6, claim },
    ],
  };
}

async function withHost(access: 'edit' | 'read_only', run: (host: PlaywrightTauriHost) => Promise<void>) {
  const host = new PlaywrightTauriHost();
  try {
    (host as unknown as { seedPersonalChat: (id: string, value: FakePersonalChat) => void })
      .seedPersonalChat('thread-p', chat(access));
    await run(host);
  } finally { await host.dispose(); }
}

describe('personal resource host fixtures follow the native contract', () => {
  test('the personal resource operations are in the canonical inventory', () => {
    for (const name of ['personal_resource_list', 'personal_resource_open', 'personal_resource_create_markdown', 'personal_resource_save']) {
      expect(COMMAND_INVENTORY_MAP.get(name)).toMatchObject({ scope: 'core', lane: 'unary' });
    }
  });

  test('creates distinct Markdown files only in a writable Bot', async () => {
    await withHost('edit', async (host) => {
      const create = () => host.invoke('console', 'personal_resource_create_markdown', { thread_id: 'thread-p' });
      const [first, second] = await Promise.all([create(), create()]);
      expect(first).toMatchObject({ threadId: 'thread-p', kind: 'document', title: 'Untitled.md', state: 'saved', admission: { content: '', readOnly: false } });
      expect(second).toMatchObject({ title: 'Untitled 2.md' });
    });
    await withHost('read_only', async (host) => {
      await expect(host.invoke('console', 'personal_resource_create_markdown', { thread_id: 'thread-p' })).rejects.toMatchObject({ code: 'read_only' });
    });
  });

  test('list pages, opens by id only, and keeps the claim rule', async () => {
    await withHost('edit', async host => {
      const list = await host.invoke('console', 'personal_resource_list', { thread_id: 'thread-p', limit: 2 }) as
        { resources: Array<{ resourceId: string }>; nextCursor: string | null };
      expect(list.resources.map(item => item.resourceId)).toEqual(['art_1', 'file_task']);
      const next = await host.invoke('console', 'personal_resource_list', {
        thread_id: 'thread-p', cursor: list.nextCursor,
      }) as { resources: Array<{ resourceId: string }>; nextCursor: string | null };
      expect(next.resources.map(item => item.resourceId)).toEqual(['file_declared']);
      expect(next.nextCursor).toBeNull();
      await expect(host.invoke('console', 'personal_resource_open', {
        thread_id: 'thread-p', resource_id: 'file_declared',
      })).rejects.toMatchObject({ code: 'not_found' });
      await expect(host.invoke('console', 'personal_resource_open', {
        thread_id: 'thread-p', resource_id: 'file_declared', claim: { ...wire, generation: 2 },
      })).rejects.toMatchObject({ code: 'not_found' });
      const opened = await host.invoke('console', 'personal_resource_open', {
        thread_id: 'thread-p', resource_id: 'file_declared', claim: wire,
      }) as { admission: { sha256: string; content: string } };
      expect(opened.admission).toMatchObject({ content: 'a,b', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
      await expect(host.invoke('console', 'personal_resource_open', {
        thread_id: 'thread-p', resource_id: 'file_task', path: '/etc/hosts',
      })).rejects.toMatchObject({ code: 'invalid_request' });
      await expect(host.invoke('console', 'personal_resource_list', { thread_id: 'other' }))
        .rejects.toMatchObject({ code: 'not_found' });
    });
  });

  test('save needs the opened version, and an archived chat refuses', async () => {
    await withHost('edit', async host => {
      const opened = await host.invoke('console', 'personal_resource_open', {
        thread_id: 'thread-p', resource_id: 'file_task',
      }) as { admission: { modifiedAt: number; sha256: string } };
      const base = { thread_id: 'thread-p', resource_id: 'file_task', content: 'new' };
      await expect(host.invoke('console', 'personal_resource_save', {
        ...base, expected_modified_at: opened.admission.modifiedAt,
      })).rejects.toMatchObject({ code: 'invalid_request' });
      await expect(host.invoke('console', 'personal_resource_save', {
        ...base, expected_modified_at: opened.admission.modifiedAt, expected_sha256: 'f'.repeat(64),
      })).rejects.toMatchObject({ code: 'conflict' });
      const saved = await host.invoke('console', 'personal_resource_save', {
        ...base, expected_modified_at: opened.admission.modifiedAt, expected_sha256: opened.admission.sha256,
      }) as { modifiedAt: number; sha256: string };
      expect(saved.modifiedAt).toBe(opened.admission.modifiedAt + 1);
    });
    await withHost('read_only', async host => {
      await expect(host.invoke('console', 'personal_resource_save', {
        thread_id: 'thread-p', resource_id: 'file_task', content: 'x', expected_modified_at: 5,
        expected_sha256: 'a'.repeat(64),
      })).rejects.toMatchObject({ code: 'read_only' });
      const opened = await host.invoke('console', 'personal_resource_open', {
        thread_id: 'thread-p', resource_id: 'file_task',
      }) as { access: string; admission: { readOnly: boolean } };
      expect(opened).toMatchObject({ access: 'read_only', admission: { readOnly: true } });
    });
  });

  test('open_document accepts a personal identity with an empty path and nothing else', async () => {
    await withHost('edit', async host => {
      await expect(host.invoke('console', 'open_document', {
        path: '', personal: { thread_id: 'thread-p', resource_id: 'file_task', claim: null },
      })).resolves.toMatchObject({ capabilityId: expect.any(String) });
      await expect(host.invoke('console', 'open_document', {
        path: '/etc/hosts', personal: { thread_id: 'thread-p', resource_id: 'file_task' },
      })).rejects.toMatchObject({ code: 'io_failed' });
      await expect(host.invoke('console', 'open_document', {
        path: '', personal: { thread_id: 'thread-p', resource_id: 'file_task', root: '/' },
      })).rejects.toMatchObject({ code: 'io_failed' });
    });
  });
});
