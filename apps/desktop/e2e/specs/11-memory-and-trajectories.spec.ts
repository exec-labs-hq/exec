import { expect, test } from '../fixtures/test.js';
import { touchNoteExternally } from '../host/memory-notes.js';
import { MEMORY_TITLE, openSeededMemoryDetail, startEditing } from './support/memory-detail.js';
import { toasts } from '../fixtures/toasts.js';

const LESSON = 'Always invoke finite host commands through invokeFinite with the 45s watchdog.';

test.describe('Memory Search, CRUD, Optimistic Conflict Recovery, Review Queue & Trajectories', () => {
  test('lists Memory, filters by search query, and opens Memory detail', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Memory/i }).click();
    await expect.poll(() => tauriHost.getInvocations('memory_overview').length).toBeGreaterThan(0);
    await expect(page.getByText(MEMORY_TITLE).first()).toBeVisible();

    const search = page.getByRole('searchbox', { name: 'Search memories' });
    await search.fill('no such lesson');
    await expect.poll(() => tauriHost.getInvocations('memory_list').at(-1)?.args.query).toBe('no such lesson');
    await expect(page.getByText(MEMORY_TITLE)).toHaveCount(0);

    await search.fill('watchdog');
    await expect.poll(() => tauriHost.getInvocations('memory_list').at(-1)?.args.query).toBe('watchdog');
    await page.getByText(MEMORY_TITLE).first().click();
    await expect.poll(() => tauriHost.getInvocations('memory_get').length).toBeGreaterThan(0);
    await expect(page.getByText(LESSON).first()).toBeVisible();
  });

  test('edits every field with the fresh read_ref and shows the saved record', async ({ page, tauriHost }) => {
    const seeded = structuredClone(tauriHost.state.memory.notes[0]!.read_ref);
    await openSeededMemoryDetail(page);
    await startEditing(page);

    await page.getByLabel('Title', { exact: true }).fill('Renamed watchdog rule');
    await page.getByLabel('Lesson', { exact: true }).fill('Use invokeFinite for every unary call.');
    await page.getByLabel('Labels', { exact: true }).fill('ipc, timeouts');
    await page.getByLabel('Applies when', { exact: true }).fill('Adding a renderer command');
    await page.getByLabel('References', { exact: true }).fill('client.ts, watchdog.ts');
    await page.getByRole('radio', { name: 'Across projects' }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();

    await expect.poll(() => tauriHost.getInvocations('memory_update').length).toBe(1);
    expect(tauriHost.getInvocations('memory_update')[0]!.args).toMatchObject({
      memory_id: 'mem-1', read_ref: seeded,
      title: 'Renamed watchdog rule', body: 'Use invokeFinite for every unary call.',
      labels: ['ipc', 'timeouts'], applies_when: 'Adding a renderer command',
      refs: ['client.ts', 'watchdog.ts'], scope_kind: 'user_global', scope_id: null,
    });
    await expect(page.getByText('Use invokeFinite for every unary call.').first()).toBeVisible();
    await expect(page.getByText('Across projects').first()).toBeVisible();
    const saved = tauriHost.state.memory.notes[0]!;
    expect(saved.read_ref.revision).toBe(2);
    expect(saved.read_ref.read_token).not.toBe(seeded.read_token);
    expect(saved.read_ref.content_hash).not.toBe(seeded.content_hash);
  });

  test('stale edit keeps the draft, requires reading latest, then saves with the fresh read_ref', async ({
    page,
    tauriHost,
  }) => {
    const note = tauriHost.state.memory.notes[0]!;
    await openSeededMemoryDetail(page);
    await startEditing(page);
    await page.getByLabel('Title', { exact: true }).fill('My conflicting title');

    touchNoteExternally(note, tauriHost.state.nowSec + 5, { body: 'Edited by another agent.' });
    const fresh = structuredClone(note.read_ref);
    await page.getByRole('button', { name: 'Save changes' }).click();

    const notice = toasts(page).getByRole('alert').filter({ hasText: 'Your draft is kept' });
    await expect(notice).toBeVisible();
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('My conflicting title');
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(note.title).toBe(MEMORY_TITLE);

    await notice.getByRole('button', { name: 'Read latest memory' }).click();
    await expect(page.getByText('Edited by another agent.').first()).toBeVisible();
    await expect(notice).toHaveCount(0);
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('My conflicting title');
    await page.getByRole('button', { name: 'Save changes' }).click();

    await expect.poll(() => tauriHost.getInvocations('memory_update').length).toBe(2);
    expect(tauriHost.getInvocations('memory_update')[1]!.args).toMatchObject({ read_ref: fresh, title: 'My conflicting title' });
    expect(note.title).toBe('My conflicting title');
    expect(note.body).toBe(LESSON);
    expect(note.revision).toBe(3);
  });

  test('stale archive is blocked, then archive and restore succeed with fresh read_refs', async ({ page, tauriHost }) => {
    const note = tauriHost.state.memory.notes[0]!;
    await openSeededMemoryDetail(page);
    touchNoteExternally(note, tauriHost.state.nowSec + 5, { labels: ['changed-elsewhere'] });

    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Archive this memory?' });
    await dialog.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('memory_archive').length).toBe(1);
    expect(note.status).toBe('active');
    await expect(page.getByRole('button', { name: 'Read latest memory' })).toBeVisible();
    await page.getByRole('button', { name: 'Read latest memory' }).click();
    await expect(page.getByRole('button', { name: 'Read latest memory' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('dialog', { name: 'Archive this memory?' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await expect.poll(() => note.status).toBe('archived');
    expect(tauriHost.getInvocations('memory_archive').at(-1)!.args).toMatchObject({ read_ref: { revision: 2 } });

    await page.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => note.status).toBe('active');
    expect(tauriHost.getInvocations('memory_restore')[0]!.args).toMatchObject({ read_ref: { revision: 3 } });
  });

  test('approves a review-queue candidate after keyboard tab navigation', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Memory/i }).click();

    const memoryTab = page.getByRole('tab', { name: 'Memory', exact: true });
    await expect(memoryTab).toBeVisible();
    await memoryTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: /Preview/i })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => tauriHost.getInvocations('memory_candidate_list').length).toBeGreaterThan(0);

    await page.getByText('Use invokeFinite for bounded IPC').first().click();
    await expect.poll(() => tauriHost.getInvocations('memory_candidate_get').length).toBeGreaterThan(0);
    await page.getByRole('button', { name: /^(Approve memory|Add to memory|Replace memory)$/ }).click();

    await expect.poll(() => tauriHost.getInvocations('memory_candidate_approve').length).toBe(1);
    expect(tauriHost.getInvocations('memory_candidate_approve')[0]!.args).toMatchObject({ candidate_id: 'cand-1' });
    await expect.poll(() => tauriHost.state.memory.notes.length).toBe(2);
  });

  test('inspects Trajectories list and opens TrajectoryDetailScreen event inspector', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Memory/i }).click();

    await page.getByRole('tab', { name: 'Trajectories' }).click();
    await expect.poll(() => tauriHost.getInvocations('memory_trajectory_list').length).toBeGreaterThan(0);
    const trajRow = page.getByRole('button', { name: 'Ensure every unary IPC call uses invokeFinite.', exact: true });
    await expect(trajRow).toBeVisible();
    await trajRow.click();

    await expect.poll(() => tauriHost.getInvocations('memory_trajectory_get').length).toBeGreaterThan(0);
    await expect(page.getByText('Checked client.ts timeout handling.').first()).toBeVisible();
  });

  test('creates a manual memory through the form and reopens the saved record', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Memory/i }).click();
    await page.getByRole('button', { name: 'New memory', exact: true }).click();
    await page.getByLabel('Title', { exact: true }).fill('Manual release lesson');
    await page.getByLabel('Lesson', { exact: true }).fill('Verify the release from a fresh workspace.');
    await page.getByLabel('Labels', { exact: true }).fill('release, verification');
    await page.getByLabel('References', { exact: true }).fill('release notes.md, checklist.md');
    await page.getByRole('radio', { name: 'Across projects' }).click();
    await page.getByRole('button', { name: 'Save memory', exact: true }).click();
    await expect(page.getByLabel('Lesson', { exact: true })).toHaveCount(0);
    await page.getByText('Manual release lesson', { exact: true }).first().click();
    await expect(page.getByText('Verify the release from a fresh workspace.').first()).toBeVisible();
    expect(tauriHost.getInvocations('memory_create')).toHaveLength(1);
    expect(tauriHost.getInvocations('memory_create')[0]!.args).toMatchObject({
      title: 'Manual release lesson', body: 'Verify the release from a fresh workspace.',
      labels: ['release', 'verification'], refs: ['release notes.md', 'checklist.md'],
      scope_kind: 'user_global', scope_id: null,
    });
    expect(tauriHost.state.memory.notes.find((note) => note.title === 'Manual release lesson')).toMatchObject({ revision: 1, status: 'active' });
  });

  test('configures source collection and content, queues sync, and confirms imported-data removal', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Memory/i }).click();
    await page.getByRole('button', { name: 'Sources', exact: true }).click();
    await page.getByRole('button', { name: /Codex CLI/ }).click();
    await expect(page.getByRole('heading', { name: 'Codex CLI', exact: true })).toBeVisible();
    await page.getByRole('radio', { name: 'Off', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Sync now', exact: true })).toBeDisabled();
    await page.getByRole('radio', { name: 'On', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'On', exact: true })).toBeChecked();
    await page.getByRole('radio', { name: 'Details', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Details', exact: true })).toBeChecked();
    expect(tauriHost.getInvocations('memory_source_configure').map((call) => call.args)).toEqual([
      { source_id: 'src-codex', enabled: false }, { source_id: 'src-codex', enabled: true },
      { source_id: 'src-codex', content_level: 'metadata' },
    ]);
    const sync = tauriHost.holdCommand('memory_sync_start');
    await page.getByRole('button', { name: 'Sync now', exact: true }).click();
    await sync.waitForCall;
    await expect(page.getByRole('button', { name: 'Syncing...', exact: true })).toBeDisabled();
    sync.release();
    await expect(page.getByRole('button', { name: 'Sync now', exact: true })).toBeEnabled();
    expect(tauriHost.getInvocations('memory_sync_start')[0]!.args).toEqual({ source_id: 'src-codex' });
    expect(await tauriHost.invoke('console', 'memory_sync_status')).toMatchObject({ is_syncing: true, queued_sources_count: 1 });
    await expect(page.getByText('14 events', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    const purge = page.getByRole('dialog', { name: 'Remove imported session data?' });
    await purge.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(tauriHost.getInvocations('memory_source_data_delete')).toHaveLength(0);
    await expect(page.getByText('14 events', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await purge.getByRole('button', { name: 'Remove data', exact: true }).click();
    await expect(purge).toHaveCount(0);
    await expect(page.getByText('0 events', { exact: true })).toBeVisible();
    await expect(page.getByText('0 B', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('memory_source_data_delete')[0]!.args).toEqual({ source_id: 'src-codex' });
    await page.getByRole('button', { name: 'Memory sources', exact: true }).click();
    await page.getByRole('main').last().getByRole('button', { name: 'Memory', exact: true }).click();
    await page.getByRole('tab', { name: 'Trajectories', exact: true }).click();
    await expect(page.getByText('No trajectories recorded yet', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ensure every unary IPC call uses invokeFinite.' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Memory', exact: true }).click();
    await page.getByText(MEMORY_TITLE, { exact: true }).click();
    await expect(page.getByText(LESSON, { exact: true })).toBeVisible();
  });

  test('retries a failed chat from Processing and shows it waiting', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Memory/i }).click();
    await page.getByRole('tab', { name: /Preview/i }).click();
    await page.getByRole('radio', { name: 'Processing', exact: true }).click();
    await page.getByRole('button', { name: 'Try again: Session sess-1', exact: true }).click();
    await expect(page.getByText('Starts automatically.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open session sess-1', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again: Session sess-1', exact: true })).toHaveCount(0);
    expect(tauriHost.getInvocations('memory_trajectory_process')).toHaveLength(1);
    expect(tauriHost.getInvocations('memory_trajectory_process')[0]!.args).toEqual({ trajectory_id: 'traj-1' });
  });

  test('reviews an interrupted change and explicitly keeps the latest current files', async ({ page, tauriHost }) => {
    const note = tauriHost.state.memory.notes[0]!;
    tauriHost.state.memory.recoveryConflicts.push({
      operation_id: 'interrupted-edit', state: 'conflict',
      targets: [{ note_id: note.id, intended_body: 'Interrupted replacement.' }],
    });
    await openSeededMemoryDetail(page);
    await expect(page.getByText('Review interrupted changes', { exact: true })).toBeVisible();
    await expect(page.getByText('Current file', { exact: true })).toBeVisible();
    await expect(page.getByText('Interrupted replacement.', { exact: true })).toBeVisible();
    touchNoteExternally(note, tauriHost.state.nowSec + 2, { body: 'Latest human edit stays authoritative.' });
    await page.getByRole('button', { name: 'Keep current files', exact: true }).click();
    await expect(toasts(page).getByRole('alert').filter({ hasText: /changed/ })).toBeVisible();
    expect(tauriHost.state.memory.recoveryConflicts[0]!.state).toBe('conflict');
    await page.getByRole('button', { name: 'Read current files again', exact: true }).click();
    await expect(page.getByText('Latest human edit stays authoritative.').first()).toBeVisible();
    await page.getByRole('button', { name: 'Keep current files', exact: true }).click();
    await expect(page.getByText('Review interrupted changes', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Interrupted replacement.', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Latest human edit stays authoritative.')).toBeVisible();
    await expect(page.getByText('Kept current files after an interrupted change by You', { exact: true })).toBeVisible();
    expect(note).toMatchObject({ body: 'Latest human edit stays authoritative.', revision: 2 });
    expect(tauriHost.getInvocations('memory_conflict_resolve')).toHaveLength(2);
    expect(tauriHost.getInvocations('memory_conflict_resolve')[1]!.args).toMatchObject({
      operation_id: 'interrupted-edit', read_ref: note.read_ref,
    });
  });
});
