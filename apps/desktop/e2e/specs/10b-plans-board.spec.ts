import { expect, test } from '../fixtures/test.js';
import type { PlanKind, PlanLane } from '../../ui/features/plans/model/plan-board.js';

const PROJECT = 'plans-browser-qa';
const UPDATED = '2026-10-16T12:00:00Z';
const REQUEST_EXAMPLE = '<!-- exec-checklist:v1 agent-managed -->\n- [ ] C1 Keep the original request';

interface ReviewDigest {
  id: string;
  reviewed_at: string;
  open_count: number;
  total_count: number;
}

function checklist(text: string) {
  return { done: 0, total: 1, items: [{ id: 'C1', text, done: false }] };
}

function plan(id: string, title: string, kind: PlanKind, lane: PlanLane, summary: string, task?: string) {
  const folder = `${id}-${kind}`;
  const tasks = task === undefined ? null : checklist(task);
  return {
    folder, id, title, kind, lane, summary, updated_at: UPDATED, invalid_reason: null as string | null,
    thread_id: null, workspace_thread_id: null, author_harness_id: 'codex',
    checklist_done: 0, checklist_total: tasks?.total ?? 0, latest_review: null as ReviewDigest | null,
    files: [{ name: 'plan.md', kind: kind as string, label: 'Plan', topic: null as string | null, status: lane as PlanLane | null, revision: '1', checklist: tasks }],
  };
}

function planMarkdown(item: ReturnType<typeof plan>, body: string, fileName = 'plan.md'): string {
  const file = item.files.find((entry) => entry.name === fileName)!;
  const isPlan = fileName === 'plan.md';
  const approved = file.status !== null && ['approved', 'building', 'reviewing', 'done'].includes(file.status);
  const approvalNote = isPlan ? `> ${approved ? 'Approved by human.' : 'Human approval required. Not approved yet.'}\n\n` : '';
  const taskList = file.checklist === null ? '' : [
    '\n\n## Checklist',
    '',
    '<!-- exec-checklist:v1 agent-managed -->',
    ...file.checklist.items.map((task) => `- [${task.done ? 'x' : ' '}] ${task.id} ${task.text}`),
  ].join('\n');
  return [
    '---',
    `exec: ${isPlan ? 'plan' : 'doc'}/v1`,
    `id: ${item.id}`,
    `kind: ${isPlan ? item.kind : file.kind}`,
    `status: ${file.status ?? 'unknown'}`,
    `title: ${file.topic ?? item.title}`,
    `summary: ${item.summary}`,
    `updated: ${UPDATED}`,
    '---',
    '',
    `${approvalNote}${body}${taskList}`,
    '',
  ].join('\n');
}

test('scaffolds a project and reads varied plans as their files move cards across lanes', async ({ page, tauriHost }, testInfo) => {
  test.slow(); // Takes 47 s on a fast Mac against a 60 s budget, so a loaded runner times out without any fault.
  const visual = plan('EXE-1', 'Verify the visual QA campaign', 'feature', 'drafting', 'Capture the board at desktop and narrow widths.', 'Capture the light and dark board');
  const verification = plan('EXE-2', 'Verify the keyboard navigation fix', 'bug', 'planned', 'Cover focus movement and Escape.', 'Verify Escape closes the reader');
  const template = plan('EXE-3', 'Choose a shared verification template', 'decision', 'done', 'Record the checklist and evidence format.');
  const malformed = plan('EXE-4', 'EXE-4-ideation', 'feature', 'drafting', '');
  const next = plan('EXE-5', 'Add visual QA to the release checklist', 'feature', 'approved', 'Make viewport checks part of release preparation.', 'Document the desktop and narrow checks');
  const ideation = plan('EXE-6', 'Explore splitting visual QA by surface', 'ideation', 'drafting', 'Compare a single pass with separate board and reader passes.');
  malformed.folder = 'EXE-4-ideation';
  malformed.updated_at = '';
  malformed.invalid_reason = 'The status is not allowed (line 5)';
  malformed.files[0]!.status = null;
  visual.files.push(
    { name: 'request.md', kind: 'request', label: 'Request', topic: null, status: null, revision: '1', checklist: null },
    { name: 'design-prd-01-board-density.md', kind: 'design-prd', label: 'Design PRD 1', topic: 'Board density', status: 'drafting', revision: '1', checklist: checklist('Collect evidence at both viewport sizes') },
  );
  visual.checklist_total += 1;

  const visualBody = '## Capture matrix\n\nCompare the desktop and narrow layouts.\n\n- Dark appearance\n- Light appearance';
  const evidenceFile = 'design-prd-01-board-density.md';
  const evidenceBody = '## Evidence\n\n- Desktop: six columns\n- Narrow: horizontal scrolling';
  const files = new Map([
    [`${visual.folder}/plan.md`, planMarkdown(visual, visualBody)],
    [`${visual.folder}/request.md`, `# Original request\n\n\`\`\`md\n${REQUEST_EXAMPLE}\n\`\`\`\n`],
    [`${visual.folder}/${evidenceFile}`, planMarkdown(visual, evidenceBody, evidenceFile)],
    [`${verification.folder}/plan.md`, planMarkdown(verification, '## Verification matrix\n\n| Action | Expected |\n| --- | --- |\n| Escape | Close the reader |')],
    [`${template.folder}/plan.md`, planMarkdown(template, '## Accepted template\n\n1. Name the scenario.\n2. Record evidence.')],
    [`${malformed.folder}/plan.md`, planMarkdown(malformed, '## Alternatives\n\nCompare an agent-written brief with a reusable template.')],
    [`${next.folder}/plan.md`, planMarkdown(next, '## Release checks\n\nRun the same checks before each release.')],
    [`${ideation.folder}/plan.md`, planMarkdown(ideation, '## Alternatives\n\n- One shared QA pass to catch interactions.\n- Separate board and reader passes for deeper coverage.')],
  ]);
  const findingTitle = 'Check focus after closing the reader';
  const report = {
    id: '20261016-120000-abcd', file: '20261016-120000-abcd.md', revision: '1',
    plan_folder: visual.folder, invalid_reason: null, reviewer: 'Codex / GPT-5.2', reviewed_at: UPDATED,
    summary: 'The board and PRD were readable in both widths. Verify where keyboard focus returns.',
    open_count: 1,
    findings: [{ id: 'R1', line: 12, path: 'ui/plans/PlanBoard.tsx', resolved: false, severity: 'medium', title: findingTitle }],
  };
  const board = { project_name: PROJECT, truncated: false, items: [] as Array<typeof visual> };
  let projectId: string | undefined;
  tauriHost.overrideCommand('plan_board_list', ({ repository_id }) => repository_id === projectId ? board : tauriHost.state.plans.board);
  tauriHost.overrideCommand('plan_file_read', ({ folder, file }) => {
    const text = files.get(`${folder}/${file}`);
    if (text === undefined) throw new Error(`Missing test plan file: ${folder}/${file}`);
    return { text };
  });
  tauriHost.overrideCommand('review_plan_list', ({ repository_id, folder }) => ({
    reports: repository_id === projectId && folder === visual.folder && visual.latest_review !== null ? [report] : [],
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        // WebKit's editor supplies promise-backed ClipboardItems on user gestures.
        write: async (items: ClipboardItem[]) => {
          await Promise.allSettled(items.flatMap((item) => item.types.map((type) => item.getType(type))));
        },
        writeText: async (text: string) => { document.documentElement.dataset.copiedPlanCode = text; },
      },
    });
  });

  await page.goto('/console.html');
  await page.getByRole('button', { name: /Start from scratch/i }).click();
  const create = page.getByRole('dialog', { name: 'Create Project' });
  await create.getByLabel('Repository name').fill(PROJECT);
  await create.getByRole('button', { name: 'Create', exact: true }).click();
  await expect.poll(() => tauriHost.state.workspace.repositories.find((repo) => repo.name === PROJECT)?.id).toBeTruthy();
  projectId = tauriHost.state.workspace.repositories.find((repo) => repo.name === PROJECT)?.id;
  await expect(create).toBeHidden();
  expect(tauriHost.getInvocations('start_scaffold')[0]?.args).toMatchObject({ name: PROJECT, template: 'empty' });

  await page.getByRole('button', { name: /^Plans/i }).click();
  await expect(page.getByRole('heading', { name: 'Plans', exact: true })).toBeVisible();
  await expect(page.getByText('No plans yet', { exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('plan_board_list').at(-1)?.args).toEqual({ repository_id: projectId });

  // Simulate the native host publishing plans after the repository is opened.
  board.items = [visual, verification, template, malformed, next, ideation];
  // While a plan is open the drawer makes the board inert and hidden from assistive tech. A markup
  // locator still reaches it, so the board can be checked live behind the open reader.
  const boardRegion = page.locator('[role="region"][aria-label="Plan board"]');
  const lane = (name: PlanLane) => boardRegion.locator(`[data-plan-lane="${name}"]`);
  const visualCardSelector = `[data-plan-card="${visual.folder}"]`;
  const visualCard = boardRegion.locator(visualCardSelector);
  const draftCard = lane('drafting').locator(visualCardSelector);
  await expect(draftCard).toContainText(visual.summary);
  await draftCard.getByRole('button', { name: 'Show checklist, 0 of 2 done' }).click();
  await expect(visualCard.getByText('Capture the light and dark board')).toBeVisible();
  await expect(lane('planned').getByText('Bug', { exact: true })).toBeVisible();
  await expect(lane('planned').getByText('Awaiting approval')).toBeVisible();
  await expect(lane('approved').getByRole('heading', { name: 'To do', exact: true })).toBeVisible();
  await expect(lane('approved').getByText(next.title)).toBeVisible();
  await expect(lane('done').getByText('Decision', { exact: true })).toBeVisible();
  await expect(lane('drafting').getByRole('img', { name: 'Invalid header' })).toBeVisible();
  await boardRegion.focus();
  await boardRegion.press('End');
  await expect(lane('reviewing').getByRole('heading', { name: 'In review' })).toBeInViewport();
  await expect(lane('done').getByRole('heading', { name: 'Done' })).toBeInViewport();
  await boardRegion.press('Home');
  await expect(lane('drafting').getByRole('heading', { name: 'Drafting' })).toBeInViewport();

  const openVerification = lane('planned').getByRole('button', { name: `Open ${verification.id} ${verification.title}` });
  await openVerification.click();
  const reader = page.getByRole('dialog');
  await reader.getByRole('tab', { name: 'Plan', exact: true }).click();
  await expect(reader.getByRole('heading', { name: 'Verification matrix' })).toBeVisible();
  await expect(reader.getByRole('cell', { name: 'Close the reader' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
  await expect(openVerification).toBeFocused();

  const openTemplate = lane('done').getByRole('button', { name: `Open ${template.id} ${template.title}` });
  await openTemplate.click();
  await reader.getByRole('tab', { name: 'Plan', exact: true }).click();
  await expect(reader.getByRole('heading', { name: 'Accepted template' })).toBeVisible();
  await expect(reader.getByText('Record evidence.', { exact: true })).toBeVisible();
  await reader.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(openTemplate).toBeFocused();

  await lane('drafting').getByRole('button', { name: `Open ${malformed.id} ${malformed.title}` }).click();
  await expect(reader.getByText('Summary', { exact: true })).toHaveCount(0);
  await reader.getByRole('tab', { name: 'Plan', exact: true }).click();
  await expect(reader.getByText('The status is not allowed (line 5).')).toBeVisible();
  await expect(reader.getByRole('heading', { name: 'Alternatives' })).toBeVisible();
  await reader.getByRole('button', { name: 'Close', exact: true }).click();

  await lane('drafting').getByRole('button', { name: `Open ${ideation.id} ${ideation.title}` }).click();
  await reader.getByRole('tab', { name: 'Plan', exact: true }).click();
  await expect(reader.getByText('One shared QA pass to catch interactions.')).toBeVisible();
  await expect(reader.getByRole('heading', { name: 'Checklist' })).toHaveCount(0);
  if (process.env.EXEC_E2E_CAPTURE_PLANS === '1') {
    await page.screenshot({ path: testInfo.outputPath('plan-ideation.png'), animations: 'disabled' });
  }
  await reader.getByRole('button', { name: 'Close', exact: true }).click();

  const openVisual = visualCard.getByRole('button', { name: `Open ${visual.id} ${visual.title}` });
  await openVisual.click();
  await reader.getByRole('tab', { name: 'Plan', exact: true }).click();
  await expect(reader.getByRole('heading', { name: 'Capture matrix' })).toBeVisible();
  await reader.getByRole('tab', { name: 'Design PRD 1', exact: true }).click();
  await expect(reader.getByRole('heading', { name: 'Evidence' })).toBeVisible();
  await expect(reader.getByText('Desktop: six columns')).toBeVisible();
  if (process.env.EXEC_E2E_CAPTURE_PLANS === '1') {
    await page.screenshot({ path: testInfo.outputPath('plan-visual-qa-evidence.png'), animations: 'disabled' });
  }
  await reader.getByRole('tab', { name: 'Request' }).click();
  const requestCode = reader.getByRole('region', { name: /code preview/i });
  await expect(requestCode).toBeVisible();
  await requestCode.getByRole('button', { name: 'Copy code' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-copied-plan-code', REQUEST_EXAMPLE);

  // Leave the reader open as the board picks up each new file revision on its normal poll.
  const file = visual.files[0]!;
  const moveVisualPlan = (status: PlanLane, updatedAt = UPDATED) => {
    file.status = status;
    file.revision = `${status}-${updatedAt}`;
    visual.updated_at = updatedAt;
    files.set(`${visual.folder}/${file.name}`, planMarkdown(visual, visualBody));
    visual.lane = status;
  };
  for (const status of ['planned', 'approved', 'building'] as const) {
    moveVisualPlan(status);
    await expect(lane(status).locator(visualCardSelector)).toHaveCount(1);
    await expect(visualCard).toHaveCount(1);
    await expect(reader.getByRole('tab', { name: 'Request', selected: true })).toBeVisible();
  }
  await expect(requestCode).toBeVisible();
  await reader.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(lane('building').getByRole('button', { name: `Open ${visual.id} ${visual.title}` })).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'EXE-1 moved to Building.' })).toBeAttached();

  for (const entry of visual.files) {
    if (entry.checklist === null) continue;
    entry.checklist.done = entry.checklist.total;
    entry.checklist.items.forEach((task) => { task.done = true; });
  }
  files.set(`${visual.folder}/${evidenceFile}`, planMarkdown(visual, evidenceBody, evidenceFile));
  visual.checklist_done = visual.checklist_total;
  moveVisualPlan('reviewing');
  const reviewLane = lane('reviewing');
  await expect(reviewLane.getByRole('heading', { name: 'In review', exact: true })).toBeVisible();
  await expect(reviewLane.locator(visualCardSelector)).toHaveCount(1);
  await expect(reviewLane.getByRole('button', { name: 'Show checklist, 2 of 2 done' })).toBeVisible();
  await openVisual.click();
  await expect(reader.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  await expect(reader.getByRole('tab', { name: 'Reviews' })).toHaveCount(0);
  await expect(reader.getByText('Work is ready for review.')).toBeVisible();
  await reader.getByRole('button', { name: 'Close', exact: true }).click();
  visual.latest_review = { id: report.id, reviewed_at: UPDATED, open_count: 1, total_count: 1 };
  await expect(reviewLane.getByText('1 open finding', { exact: true })).toBeVisible();

  if (process.env.EXEC_E2E_CAPTURE_PLANS === '1') {
    await page.setViewportSize({ width: 2320, height: 960 });
    await page.mouse.move(0, 0);
    await expect(page.getByText('Checklist: 2 of 2 steps done. Click to show the steps.')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('plans-review-board.png'), animations: 'disabled' });
  }

  await openVisual.click();
  await expect(reader.getByRole('tab', { name: /Reviews/, selected: true })).toBeVisible();
  await expect(reader.getByText(findingTitle, { exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('review_plan_list').at(-1)?.args).toEqual({ repository_id: projectId, folder: visual.folder });
  if (process.env.EXEC_E2E_CAPTURE_PLANS === '1') {
    await page.screenshot({ path: testInfo.outputPath('plan-review-findings.png'), animations: 'disabled' });
  }
  await reader.getByRole('button', { name: 'Close', exact: true }).click();

  // Second review pass with only Pass 1's report keeps Reviews history without stale badges.
  moveVisualPlan('building', '2026-10-16T12:05:00Z');
  moveVisualPlan('reviewing', '2026-10-16T12:10:00Z');
  await expect(reviewLane.locator(visualCardSelector)).toHaveCount(1);
  await expect(reviewLane.getByText('1 open finding', { exact: true })).toHaveCount(0);
  await openVisual.click();
  await expect(reader.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  await expect(reader.getByText('Work is ready for review.')).toBeVisible();
  await reader.getByRole('tab', { name: 'Reviews', exact: true }).click();
  await expect(reader.getByText(findingTitle, { exact: true })).toBeVisible();
  await reader.getByRole('button', { name: 'Close', exact: true }).click();

  report.reviewed_at = '2026-10-16T12:15:00Z';
  visual.latest_review = { id: report.id, reviewed_at: report.reviewed_at, open_count: 0, total_count: 1 };
  report.open_count = 0;
  report.findings[0]!.resolved = true;
  moveVisualPlan('done', '2026-10-16T12:16:00Z');
  await expect(lane('done').locator(visualCardSelector)).toHaveCount(1);
  await expect(reviewLane.locator(visualCardSelector)).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'EXE-1 moved to Done.' })).toBeAttached();
});
