import { expect, test } from '../fixtures/test.js';
import { openChangesPanel, openSeededWorkspace } from './support/open-workspace.js';

test.describe('Plans Kanban Board, PlanModal Reader, Open in Editor/Chat & Workspace Code Reviews', () => {
  test('renders Plans Kanban board, opens PlanModal, switches tabs, and opens plan in workspace chat', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await page.getByRole('button', { name: /^Plans/i }).click();
    await expect(page.getByRole('heading', { name: 'Plans' })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('plan_board_list').length).toBeGreaterThan(0);

    const planCard = page.getByText('Playwright Browser UI Integration').first();
    await expect(planCard).toBeVisible();
    await planCard.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('1 of 2 checklist items done.')).toBeVisible();

    const planTab = dialog.getByRole('tab', { name: 'Plan', exact: true });
    await expect(planTab).toBeVisible();
    await planTab.click();
    await expect.poll(() => tauriHost.getInvocations('plan_file_read').length).toBeGreaterThan(0);
    expect(tauriHost.getInvocations('plan_file_read').at(-1)!.args).toEqual({ repository_id: 'repo-1', folder: '2026-10-16-audit-plan', file: 'plan.md' });
    await expect(dialog.getByText('Boot auth harness').first()).toBeVisible();

    const reviewsTab = dialog.getByRole('tab', { name: /Reviews/i }).first();
    await expect(reviewsTab).toBeVisible();
    await reviewsTab.click();
    await expect.poll(() => tauriHost.getInvocations('review_plan_list').length).toBeGreaterThan(0);
    expect(tauriHost.getInvocations('review_plan_list').at(-1)!.args).toEqual({ repository_id: 'repo-1', folder: '2026-10-16-audit-plan' });
    await expect(dialog.getByText('Guard stale session epochs').first()).toBeVisible();

    await dialog.getByRole('button', { name: 'Open chat' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first().getByRole('tab', { selected: true })).toContainText('Playwright Integration');
  });

  test('renders WorkspaceReviewSection in Changes panel and opens a finding in the editor', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await openChangesPanel(page);
    await expect.poll(() => tauriHost.getInvocations('review_workspace_list').length).toBeGreaterThan(0);

    const reviewRegion = page.getByRole('region', { name: 'Latest review' });
    await expect(reviewRegion).toBeVisible();
    await expect(reviewRegion.getByText('1 open finding')).toBeVisible();
    await expect(reviewRegion.getByText('Guard stale session epochs')).toBeVisible();

    await reviewRegion.getByRole('button', { name: /src\/index\.ts:12/i }).click();

    await expect(page.getByRole('tab', { name: /index\.ts, file/i })).toBeVisible();
    expect(tauriHost.getInvocations('resolve_workspace_file_link').at(-1)?.args).toMatchObject({
      relative_path: 'src/index.ts', thread_id: 'wt-main',
    });
    await expect(reviewRegion.getByRole('status')).toHaveCount(0);
  });

  test('shows a missing-file notice when the finding target is gone and opens nothing', async ({
    page,
    tauriHost,
  }) => {
    for (const path of [...tauriHost.state.workspace.files.keys()]) {
      if (path.endsWith('/src/index.ts')) tauriHost.state.workspace.files.delete(path);
    }

    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await openChangesPanel(page);

    const reviewRegion = page.getByRole('region', { name: 'Latest review' });
    await expect(reviewRegion).toBeVisible();
    await reviewRegion.getByRole('button', { name: /src\/index\.ts:12/i }).click();

    await expect(page.getByText('That file is no longer in this workspace.')).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('resolve_workspace_file_link').length).toBe(1);
    await expect(page.getByRole('tab', { name: /index\.ts, file/i })).toHaveCount(0);
  });

  test('starts a new review with the selected agent and sends the report instruction', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await openChangesPanel(page);
    await page.getByLabel('Source control', { exact: true }).getByRole('button', { name: 'Review', exact: true }).click();
    const request = page.getByRole('dialog', { name: 'Review changes' });
    await expect(request).toBeVisible();
    const start = request.getByRole('button', { name: 'Start review', exact: true });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(request).toHaveCount(0);
    await expect.poll(() => tauriHost.getInvocations('harness_session_send').length).toBe(1);
    expect(tauriHost.getInvocations('harness_session_create')[0]?.args).toMatchObject({ thread_id: 'wt-main', harness_id: 'codex' });
    const send = tauriHost.getInvocations('harness_session_send')[0]!.args;
    expect(send.text).toContain('Use the exec-reviewer-guide skill.');
    expect(send.text).toMatch(/Report id: \d{8}-\d{6}-[a-z0-9]{4}/);
    expect(send.text).toContain('Reviewer:');
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first().getByRole('tab', { selected: true })).toContainText(/Review/i);
  });

});
