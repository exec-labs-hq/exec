import { expect, test } from '../fixtures/test.js';
import { openProjectDeletion, revealSeededRepository } from './support/workspace-actions.js';
import { toasts } from '../fixtures/toasts.js';

test.describe('Home Composer Entry Flows, Repository Onboarding & Project Deletion', () => {
  test('carries a Home draft into a new personal Bot and sends it there', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    const composerInput = page.getByRole('textbox', { name: 'Task for coding agent' });
    await expect(composerInput).toBeVisible();
    const prompt = 'Write a benchmark for ring buffer throughput';
    await composerInput.fill(prompt);

    const sendBtn = page.getByRole('button', { name: 'Send task' });
    // A draft is never homeless: Home sends to the latest bot until another place is chosen.
    await expect(sendBtn).toBeEnabled();
    await page.getByRole('button', { name: 'Prompt destination: Investigate flaky CI timeout', exact: true }).click();
    await page.getByRole('dialog', { name: 'Choose prompt destination' })
      .getByRole('button', { name: 'Create bot', exact: true }).click();

    const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
    await setup.getByLabel('Name', { exact: true }).fill('Benchmark Bot');
    await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
    await expect(setup).toBeHidden();
    expect(tauriHost.getInvocations('harness_personal_bot_create')).toHaveLength(1);
    const creation = tauriHost.getInvocations('harness_personal_bot_create')[0]!.args;
    expect(creation).toMatchObject({ title: 'Benchmark Bot', conversation_id: expect.any(String) });
    await expect(page.getByRole('button', { name: 'Prompt destination: Benchmark Bot', exact: true })).toBeVisible();
    await expect(composerInput).toHaveValue(prompt);
    await expect(page.getByText('How can I help you?', { exact: true })).toBeVisible();
    const viewer = page.getByRole('complementary', { name: 'Bot viewer' });
    await expect(viewer.getByText('Delegated work and the files it produces appear here as the task goes.')).toBeVisible();
    expect(tauriHost.getInvocations('personal_resource_list').at(-1)?.args).toEqual({
      thread_id: creation.conversation_id,
    });
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    expect(tauriHost.getInvocations('harness_session_send')).toHaveLength(0);

    await expect(sendBtn).toBeEnabled();
    await sendBtn.click();

    await expect.poll(() => tauriHost.getInvocations('harness_session_send').length).toBe(1);
    expect(tauriHost.getInvocations('harness_session_send')[0]?.args).toMatchObject({
      conversation_id: creation.conversation_id,
      display_text: prompt,
    });
    await expect(page.getByText(`Processed: ${prompt}`, { exact: true })).toBeVisible();
  });

  test('validates and clones a GitHub repository from OpenGitHubModal', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await page.getByRole('button', { name: /Clone from GitHub/i }).click();
    await expect(page.getByText('Clone GitHub repository')).toBeVisible();

    const urlInput = page.getByRole('textbox', { name: /^Repository URL/ });
    await urlInput.fill('not-a-valid-url');
    await page.getByRole('button', { name: /Clone repository/i }).click();
    await expect(toasts(page).getByText('Enter a valid HTTPS or SSH Git repository URL.')).toBeVisible();

    await urlInput.fill('https://github.com/exec/audio-engine.git');
    await page.getByRole('button', { name: /Clone repository/i }).click();

    await expect.poll(() => tauriHost.getInvocations('start_clone').length).toBe(1);
    expect(tauriHost.getInvocations('start_clone')[0]?.args).toMatchObject({
      url: 'https://github.com/exec/audio-engine.git',
    });
  });

  test('scaffolds a new project from QuickStartModal including missing Node.js runtime install', async ({
    page,
    tauriHost,
  }) => {
    (tauriHost as any).setMissingNodeRuntime(true);
    await page.goto('/console.html');

    await page.getByRole('button', { name: /Start from scratch/i }).click();
    const dialog = page.getByRole('dialog', { name: 'Create Project', exact: true });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel('Repository name').fill('web-dashboard');
    await dialog.getByRole('radio', { name: /Next\.js/i }).click();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();

    await expect(page.getByText('Node.js is required for Next.js.')).toBeVisible();
    await page.getByRole('button', { name: 'Yes, install with Homebrew' }).click();

    await expect.poll(() => tauriHost.getInvocations('start_install_scaffold_requirement').length).toBe(1);
    await expect.poll(() => tauriHost.getInvocations('start_scaffold').length).toBe(1);
    expect(tauriHost.getInvocations('start_scaffold')[0]?.args).toMatchObject({
      name: 'web-dashboard',
      template: 'nextjs',
    });
  });

  test('opens a local folder project via pick_folder and start_register_repository', async ({
    page,
    tauriHost,
  }) => {
    (tauriHost as any).setPickedFolder('/workspace/local-rust-service');
    await page.goto('/console.html');

    await page.getByRole('button', { name: /Open Project/i }).click();

    await expect.poll(() => tauriHost.getInvocations('pick_folder').length).toBe(1);
    await expect.poll(() => tauriHost.getInvocations('start_register_repository').length).toBe(1);
    expect(tauriHost.getInvocations('start_register_repository')[0]?.args).toEqual({
      path: '/workspace/local-rust-service',
    });
  });

  test('shows affected Loops in ProjectDeletionDialog and deletes repository on confirmation', async ({
    page,
    tauriHost,
  }) => {
    const dialog = await openProjectDeletion(page);
    await dialog.getByRole('button', { name: 'Delete project' }).click();
    await expect(dialog).toBeHidden();

    await expect.poll(() => tauriHost.getInvocations('delete_repository').length).toBe(1);
    expect(tauriHost.getInvocations('delete_repository')[0]?.args).toEqual({
      repository_id: 'repo-1',
    });
    await expect(page.getByRole('button', { name: /^(Expand|Collapse) exec-monorepo$/ })).toHaveCount(0);
    expect(tauriHost.state.workspace.repositories).toEqual([]);
    expect(tauriHost.state.workspace.threads).toEqual([]);
    expect(tauriHost.state.loops.definitions).toEqual([]);
    await page.getByRole('button', { name: /^Loops/i }).click();
    await expect(page.getByRole('heading', { name: 'Loops', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Nightly Audit,/ })).toHaveCount(0);
  });

  test('cancelled project deletion preserves the repository and its Loops', async ({ page, tauriHost }) => {
    const before = structuredClone(tauriHost.state.loops.definitions);
    const dialog = await openProjectDeletion(page);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(tauriHost.getInvocations('delete_repository')).toHaveLength(0);
    expect(tauriHost.state.workspace.repositories).toHaveLength(1);
    expect(tauriHost.state.loops.definitions).toEqual(before);
    await expect(await revealSeededRepository(page)).toBeVisible();
    await page.getByRole('button', { name: /^Loops/i }).click();
    await expect(page.getByRole('button', { name: /^Nightly Audit,/ })).toBeVisible();
  });

  test('failed project deletion retains the project and Loops and displays recovery', async ({ page, tauriHost }) => {
    const before = structuredClone(tauriHost.state.loops.definitions);
    tauriHost.failNext('delete_repository', { code: 'delete_failed', message: 'Project could not be deleted. Try again.', retryable: true });
    const dialog = await openProjectDeletion(page);
    await dialog.getByRole('button', { name: 'Delete project', exact: true }).click();
    await expect(toasts(page).getByRole('alert')).toContainText("Couldn't complete that action. Try again.");
    expect(tauriHost.getInvocations('delete_repository')).toHaveLength(1);
    expect(tauriHost.state.workspace.repositories).toHaveLength(1);
    expect(tauriHost.state.loops.definitions).toEqual(before);
    await expect(await revealSeededRepository(page)).toBeVisible();
    await page.getByRole('button', { name: /^Loops/i }).click();
    await expect(page.getByRole('button', { name: /^Nightly Audit,/ })).toBeVisible();
  });
});
