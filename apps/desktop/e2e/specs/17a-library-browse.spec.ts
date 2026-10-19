import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';

const PROJECTS = ['Atlas', 'Beacon', 'Cedar', 'Delta', 'Ember', 'Fjord'];

function seedLibrary(host: PlaywrightTauriHost): void {
  const { workspace } = host.state;
  const repository = workspace.repositories[0]!;
  const thread = workspace.threads[0]!;
  workspace.repositories = PROJECTS.map((name, index) => ({
    ...repository, id: `library-repo-${index}`, name, path: `/workspace/${name.toLowerCase()}`,
  }));
  workspace.threads = workspace.repositories.map((repo, index) => ({
    ...thread, id: `library-thread-${index}`, repositoryId: repo.id, title: `${repo.name} workspace`,
    branch: `feature/${repo.name.toLowerCase()}`, worktreePath: `${repo.path}/checkout`,
  }));
  workspace.files.clear();
  for (const [index, checkout] of workspace.threads.entries()) {
    for (const name of ['README.md', 'package.json']) {
      const path = `${checkout.worktreePath}/${name}`;
      workspace.files.set(path, {
        path, name, kind: 'file', language: name.endsWith('.md') ? 'markdown' : 'json',
        content: name.endsWith('.md') ? `# ${PROJECTS[index]} guide` : JSON.stringify({ name: PROJECTS[index] }),
        modifiedAt: host.state.nowMs - index * 1000,
      });
    }
  }
  // The default project handlers list all threads together. These fixtures model scoped native lists.
  host.overrideCommand('artifact_project_list', args => {
    const index = workspace.threads.findIndex(value => value.id === args.thread_id);
    const draft = Boolean(args.draft);
    if (index < 0 || index > 1 || (draft && index !== 0)) return { artifacts: [] };
    const title = `${PROJECTS[index]} ${draft ? 'Sketch' : 'Report'}`;
    const slug = title.toLowerCase().replaceAll(' ', '-');
    return { artifacts: [{
      artifactId: `artifact-${index}-${draft}`, slug, title, draft,
      folder: `${draft ? '.exec/artifacts' : 'artifacts'}/${slug}`, entry: 'index.html',
      currentVersion: 1, files: ['index.html'], missing: false, updatedAt: '2026-10-16T12:00:00Z',
    }] };
  });
  host.overrideCommand('studio_project_list', args => {
    const index = workspace.threads.findIndex(value => value.id === args.thread_id);
    const draft = Boolean(args.draft);
    if (index < 0 || index > 1 || (draft && index !== 0)) return { projects: [] };
    const title = `${PROJECTS[index]} ${draft ? 'Wireframe' : 'Dashboard'}`;
    return { projects: [{
      projectId: `canvas-${index}-${draft}`, slug: title.toLowerCase().replaceAll(' ', '-'), title,
      pages: [{ id: '0:1', name: 'Page 1', file: 'pages/page-1.pen' }],
      updatedAt: '2026-10-16T12:00:00Z', missing: false,
    }] };
  });
}

async function openLibrary(page: Page): Promise<void> {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Browse project: Atlas', exact: true })).toBeVisible();
}

async function selectProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(page.getByRole('button', { name: `Project: ${name}`, exact: true })).toBeVisible();
}

test.describe('Library navigation, overview and catalogue filters', () => {
  test.beforeEach(({ tauriHost }) => { seedLibrary(tauriHost); });

  test('enters from sidebar and palette, shows accurate overview and expands more than four projects', async ({ page }) => {
    await openLibrary(page);
    const main = page.getByRole('main').last();
    for (const [label, value] of [['Projects', '6'], ['Files', '12'], ['Artifacts', '3'], ['Canvases', '3']]) {
      const card = main.locator('div.grid').first().locator(':scope > div').filter({ has: page.getByText(label!, { exact: true }) });
      await expect(card.locator('p')).toHaveText(value!);
    }
    await expect(main.getByText('6 worktrees', { exact: true })).toBeVisible();
    await expect(main.getByText('6 markdown', { exact: true })).toBeVisible();
    await expect(main.getByText('6 config', { exact: true })).toBeVisible();
    await expect(main.getByText('2 saved', { exact: true })).toHaveCount(2);
    await expect(main.getByText('1 draft', { exact: true })).toHaveCount(2);
    const cards = page.getByRole('button', { name: /^Browse project:/ });
    await expect(cards).toHaveCount(4);
    await page.getByRole('button', { name: 'Show all (6)', exact: true }).click();
    await expect(cards).toHaveCount(6);
    await expect(page.getByRole('button', { name: 'Show less', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', { name: 'Show less', exact: true }).click();
    await expect(cards).toHaveCount(4);
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const palette = page.getByRole('dialog', { name: 'Search', exact: true });
    await palette.getByPlaceholder('Search tasks, worktrees, projects, and pages').fill('Library');
    await palette.getByRole('option', { name: /Library/ }).click();
    await expect(palette).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
  });

  test('switches all five tabs with keyboard and browses a project card into its files', async ({ page }) => {
    await openLibrary(page);
    const tabs = page.getByRole('tablist', { name: 'Library views' });
    await expect(tabs.getByRole('tab')).toHaveCount(5);
    await expect(tabs.getByRole('tab', { name: /^Files/ })).toHaveText('Files12');
    await expect(tabs.getByRole('tab', { name: /^Artifacts/ })).toHaveText('Artifacts3');
    await expect(tabs.getByRole('tab', { name: /^Canvases/ })).toHaveText('Canvases3');
    await tabs.getByRole('tab', { name: 'Overview', exact: true }).focus();
    for (const label of ['Files', 'Generations', 'Artifacts', 'Canvases']) {
      await page.keyboard.press('ArrowRight');
      const selected = tabs.getByRole('tab', { name: new RegExp(`^${label}`) });
      await expect(selected).toHaveAttribute('aria-selected', 'true');
      await expect(selected).toBeFocused();
    }
    await page.keyboard.press('Home');
    await expect(tabs.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Browse project: Beacon', exact: true }).click();
    await expect(tabs.getByRole('tab', { name: /^Files/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Project: Beacon', exact: true })).toBeVisible();
    const tree = page.getByRole('complementary', { name: 'Project files tree' });
    await expect(tree.getByRole('button', { name: /^Preview file:/ })).toHaveCount(2);
    await expect(tree.getByRole('button', { name: /^Beacon/ })).toBeVisible();
    await expect(page.locator('div[aria-label="Document preview"]')).toContainText('Beacon');
  });

  test('searches the project picker and combines project, text and saved/draft filters', async ({ page }) => {
    await openLibrary(page);
    await page.getByRole('tab', { name: /^Artifacts/ }).click();
    await page.getByRole('button', { name: 'Project: All projects', exact: true }).click();
    const pickerSearch = page.getByRole('combobox', { name: 'Search projects', exact: true });
    await expect(pickerSearch).toBeFocused();
    await pickerSearch.fill('atLa');
    await expect(page.getByRole('option')).toHaveCount(2);
    await page.getByRole('option', { name: 'Atlas', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Open artifact:/ })).toHaveCount(2);
    await page.getByRole('radio', { name: 'Saved 1', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open artifact: Atlas Report, saved', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Atlas Sketch, draft/ })).toHaveCount(0);
    await page.getByRole('radio', { name: 'Drafts 1', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open artifact: Atlas Sketch, draft', exact: true })).toBeVisible();
    await page.getByRole('radio', { name: 'All 2', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'Search Library', exact: true });
    await search.fill('ARTIFACTS/atlas-report');
    await expect(page.getByRole('button', { name: /^Open artifact:/ })).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear search query', exact: true }).click();
    await selectProject(page, 'All projects');
    await search.fill('bEaCoN');
    await expect(page.getByRole('button', { name: 'Open artifact: Beacon Report, saved', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Open artifact:/ })).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear search query', exact: true }).click();
    await page.getByRole('tab', { name: /^Canvases/ }).click();
    await page.getByRole('radio', { name: 'Drafts 1', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open canvas: Atlas Wireframe, draft', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Open canvas:/ })).toHaveCount(1);
    await page.getByRole('tab', { name: /^Artifacts/ }).click();
    await expect(page.getByRole('button', { name: /^Open artifact:/ })).toHaveCount(3);
  });

  test('collapses project groups independently and recovers no-result and empty state filters', async ({ page }) => {
    await openLibrary(page);
    for (const label of ['Artifacts', 'Canvases']) {
      await page.getByRole('tab', { name: new RegExp(`^${label}`) }).click();
      const toggle = page.getByRole('button', { name: 'Toggle Atlas', exact: true });
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('button', { name: /^Open (artifact|canvas): Atlas/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Open (artifact|canvas): Beacon/ })).toBeVisible();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('button', { name: /^Open (artifact|canvas): Atlas/ })).toHaveCount(2);
      await page.getByRole('searchbox', { name: 'Search Library', exact: true }).fill('not-a-library-item');
      await expect(page.getByText('No items match your search', { exact: true }).filter({ visible: true })).toBeVisible();
      await page.getByRole('button', { name: 'Clear search', exact: true }).click();
      await selectProject(page, 'Beacon');
      await page.getByRole('radio', { name: 'Drafts 0', exact: true }).click();
      await expect(page.getByText(`No draft ${label.toLowerCase()}`, { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Show all', exact: true }).click();
      await expect(page.getByRole('button', { name: /^Open (artifact|canvas): Beacon/ })).toBeVisible();
      await selectProject(page, 'All projects');
    }
  });

  test('shows distinct empty catalogue, empty tab and no-project guidance', async ({ page, tauriHost }) => {
    tauriHost.state.workspace.files.clear();
    tauriHost.overrideCommand('artifact_project_list', () => ({ artifacts: [] }));
    tauriHost.overrideCommand('studio_project_list', () => ({ projects: [] }));
    await openLibrary(page);
    await expect(page.getByText('No items in your Library yet', { exact: true })).toBeVisible();
    for (const [tab, title] of [['Files', 'No project files found'], ['Artifacts', 'No artifacts found'], ['Canvases', 'No canvases found']]) {
      await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
      await expect(page.getByText(title!, { exact: true })).toBeVisible();
    }
    tauriHost.state.workspace.repositories = [];
    tauriHost.state.workspace.threads = [];
    await page.reload();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByText('No project folders yet', { exact: true })).toBeVisible();
    await expect(page.getByText('Add a project repository to browse its files, generations, artifacts, and canvases here.', { exact: true })).toBeVisible();
  });
});
