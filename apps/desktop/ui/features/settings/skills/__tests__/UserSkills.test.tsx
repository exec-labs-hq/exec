import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { NavigationGuardContext, type LeaveGuard } from '../../../../components/navigation-guard/public.js';
import { SkillsSettingsPage } from '../SkillsSettingsPage.js';
import { SkillViewer } from '../components/SkillViewer.js';
import { UserSkills } from '../components/UserSkills.js';

const mocks = vi.hoisted(() => ({
  getSkill: vi.fn(),
  listSkills: vi.fn(),
  skillStatus: vi.fn(),
  listAllSkills: vi.fn(),
  installSkills: vi.fn(),
  listSkillFiles: vi.fn(),
  readSkillFile: vi.fn(),
}));
vi.mock('../../../orchestration/public.js', () => ({
  orchestrationDeleteSkill: vi.fn(),
  orchestrationGetSkill: mocks.getSkill,
  orchestrationPublishSkill: vi.fn(),
  orchestrationSaveSkill: vi.fn(),
  orchestrationInstallSkills: mocks.installSkills,
  orchestrationListAllSkills: mocks.listAllSkills,
  orchestrationListSkills: mocks.listSkills,
  orchestrationSkillStatus: mocks.skillStatus,
  orchestrationListSkillFiles: mocks.listSkillFiles,
  orchestrationReadSkillFile: mocks.readSkillFile,
}));
vi.mock('../../../../platform/tauri/window.js', () => ({
  openExternalUrl: vi.fn(async () => undefined),
}));

const summary = {
  id: 'skill-1',
  name: 'API Contract Check',
  slug: 'api-contract-check',
  preview: '# API Contract Check\n\nVerify wire DTO schemas.',
  createdAt: 't0',
  updatedAt: 't1',
};

const secondSummary = {
  id: 'skill-2',
  name: 'Release Checklist',
  slug: 'release-checklist',
  preview: '# Release Checklist\n\nTag and verify.',
  createdAt: 't0',
  updatedAt: 't1',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setFormValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  vi.clearAllMocks();
});

async function mount(props: Partial<Parameters<typeof UserSkills>[0]> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onView = vi.fn();
  const onError = vi.fn();
  await act(async () =>
    root.render(<UserSkills skills={[summary]} onChanged={async () => undefined} onView={onView} onError={onError} {...props} />),
  );
  const button = (label: string) =>
    Array.from(host.querySelectorAll('button')).find((candidate) => candidate.textContent?.includes(label));
  return { host, button, onView, onError, done: async () => { await act(async () => root.unmount()); host.remove(); } };
}

it('lists skills from the summary alone, without reading any body', async () => {
  const view = await mount();
  expect(view.host.textContent).toContain('API Contract Check');
  expect(view.host.textContent).toContain('# API Contract Check');
  expect(mocks.getSkill).not.toHaveBeenCalled();
  await view.done();
});

it('reads the body when a skill is opened and hands the full skill to the viewer', async () => {
  const full = { ...summary, body: '# Full body\nAll the steps.' };
  mocks.getSkill.mockResolvedValue(full);
  const view = await mount();
  const row = Array.from(view.host.querySelectorAll('button')).find((b) => b.textContent?.includes('API Contract Check'));
  await act(async () => row?.click());
  expect(mocks.getSkill).toHaveBeenCalledWith('skill-1');
  expect(view.onView).toHaveBeenCalledWith(full);
  await view.done();
});

it('opens the editor with the body fetched on demand', async () => {
  mocks.getSkill.mockResolvedValue({ ...summary, body: 'Editable text' });
  const view = await mount();
  await act(async () => view.button('Edit')?.click());
  expect(mocks.getSkill).toHaveBeenCalledWith('skill-1');
  expect(view.host.querySelector('textarea')?.value).toBe('Editable text');
  await view.done();
});

it('says so with fixed copy, never the host message, when the body cannot be read, and opens nothing', async () => {
  mocks.getSkill.mockRejectedValue({ message: 'secret-host-detail' });
  const view = await mount();
  await act(async () => view.button('Edit')?.click());
  expect(view.onError).toHaveBeenCalledExactlyOnceWith('That skill could not be opened.');
  expect(view.host.querySelector('textarea')).toBeNull();
  await view.done();
});

it('ignores a stale Edit response after starting Create skill and typing a draft', async () => {
  const slowA = deferred<typeof summary & { body: string }>();
  mocks.getSkill.mockReturnValueOnce(slowA.promise);
  const view = await mount();

  await act(async () => { view.button('Edit')?.click(); });
  await act(async () => { view.button('Create skill')?.click(); });

  const nameInput = view.host.querySelector<HTMLInputElement>('#skill-name')!;
  const bodyInput = view.host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    setFormValue(nameInput, 'Fresh Draft');
    setFormValue(bodyInput, 'Keep my unsaved draft');
  });

  await act(async () => {
    slowA.resolve({ ...summary, body: 'Stale skill A body' });
    await Promise.resolve();
  });

  expect(view.host.querySelector<HTMLInputElement>('#skill-name')?.value).toBe('Fresh Draft');
  expect(view.host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Keep my unsaved draft');
  expect(view.button('Create')).toBeDefined();
  await view.done();
});

it('preserves openingId and active editor when an earlier Edit request settles out of order', async () => {
  const slowA = deferred<typeof summary & { body: string }>();
  const pendingB = deferred<typeof secondSummary & { body: string }>();
  mocks.getSkill.mockImplementation((id: string) => (id === 'skill-1' ? slowA.promise : pendingB.promise));
  const view = await mount({ skills: [summary, secondSummary] });

  const editButtons = () => Array.from(view.host.querySelectorAll('button')).filter((b) => b.textContent === 'Edit');
  await act(async () => { editButtons()[0]?.click(); });
  await act(async () => { editButtons()[0]?.click(); });
  expect(view.button('Opening')).toBeDefined();

  // Skill A settles first while Skill B is still loading - openingId must remain on Skill B.
  await act(async () => {
    slowA.resolve({ ...summary, body: 'Stale A' });
    await Promise.resolve();
  });
  expect(view.host.querySelector('textarea')).toBeNull();
  expect(view.button('Opening')).toBeDefined();

  await act(async () => {
    pendingB.resolve({ ...secondSummary, body: 'Fresh B body' });
    await Promise.resolve();
  });
  expect(view.host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Fresh B body');
  expect(view.button('Opening')).toBeUndefined();
  await view.done();
});

it('drops stale user-skill viewer loads after switching SkillsSettingsPage viewMode', async () => {
  const slowOpen = deferred<typeof summary & { body: string }>();
  mocks.listSkills.mockResolvedValue([summary]);
  mocks.skillStatus.mockResolvedValue([]);
  mocks.listAllSkills.mockResolvedValue([]);
  mocks.getSkill.mockReturnValueOnce(slowOpen.promise);

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<SkillsSettingsPage />); });

  const skillRow = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('API Contract Check'));
  await act(async () => { skillRow?.click(); });

  const allModeButton = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'All skills');
  await act(async () => { allModeButton?.click(); });
  expect(host.textContent).toContain('No skills found');

  await act(async () => {
    slowOpen.resolve({ ...summary, body: '# Stale viewer' });
    await Promise.resolve();
  });
  expect(host.textContent).toContain('No skills found');
  expect(host.textContent).not.toContain('Stale viewer');

  await act(async () => root.unmount());
  host.remove();
});

it('renders an empty-body user skill as SingleDocument without listing folder files', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<SkillViewer target={{ kind: 'user', label: 'Blank Skill', body: '' }} onBack={vi.fn()} />);
  });

  expect(mocks.listSkillFiles).not.toHaveBeenCalled();
  expect(host.querySelector('nav[aria-label="Files"]')).toBeNull();
  expect(host.querySelector('section[aria-label="SKILL.md"]')).not.toBeNull();

  await act(async () => root.unmount());
  host.remove();
});

it('registers a leave guard that blocks navigation while a skill draft has unsaved changes', async () => {
  let activeGuard = null as LeaveGuard | null;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <NavigationGuardContext.Provider value={{ registerLeaveGuard: (guard) => { activeGuard = guard; }, confirmLeave: async () => true }}>
        <UserSkills skills={[summary]} onChanged={async () => undefined} onView={vi.fn()} onError={vi.fn()} />
      </NavigationGuardContext.Provider>,
    );
  });

  const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(label));
  expect(await activeGuard?.()).toBe('allow');

  await act(async () => { button('Create skill')?.click(); });
  expect(await activeGuard?.()).toBe('allow');

  const nameInput = host.querySelector<HTMLInputElement>('#skill-name')!;
  await act(async () => { setFormValue(nameInput, 'Unsaved Skill'); });
  expect(await activeGuard?.()).toBe('unsaved');

  await act(async () => { button('Cancel')?.click(); });
  expect(await activeGuard?.()).toBe('allow');

  await act(async () => root.unmount());
  host.remove();
});
