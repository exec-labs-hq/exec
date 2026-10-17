import type { Page } from '@playwright/test';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';
import type { WorkspaceTabsState } from '../../ui/entities/workspace-tab/model/state.js';
import { serializeWorkspaceTabs } from '../../ui/entities/workspace-tab/model/serialization-v1.js';

export const SCALE_WORKTREE = '/workspace/.exec-threads/repo-1/wt-main';
export const SCALE_FOLDER = 'scale-notes';
export const MULTILINGUAL_DOCUMENTS = [
  { name: '設計計画_日本語の長いファイル名と確認事項.md', heading: '日本語の設計計画', text: '保存した内容を確認します。' },
  { name: 'تقرير_مراجعة_واجهة_المستخدم_والخصوصية.md', heading: 'مراجعة واجهة المستخدم', text: 'مراجعة الخصوصية وحفظ الملاحظات.' },
  { name: 'தமிழ்_குறிப்புகள்_👩🏽‍💻_🚀.md', heading: 'தமிழ் குறிப்புகள் 👩🏽‍💻 🚀', text: 'பாதுகாப்பான சேமிப்பு மற்றும் பயனர் அனுபவம்.' },
] as const;

/** Large native file inventory plus real serialized saved tabs, below the app's 30-tab bound. */
export async function seedRecoveryWorkspaceScale(page: Page, host: PlaywrightTauriHost): Promise<void> {
  const folder = `${SCALE_WORKTREE}/${SCALE_FOLDER}`;
  host.state.workspace.files.set(folder, {
    name: SCALE_FOLDER, path: folder, kind: 'folder', content: '', language: 'plaintext', modifiedAt: host.state.nowMs,
  });
  const names: string[] = [];
  for (let index = 1; index <= 600; index++) {
    const name = `scale-note-${String(index).padStart(3, '0')}.md`;
    names.push(name);
    host.state.workspace.files.set(`${folder}/${name}`, {
      name, path: `${folder}/${name}`, kind: 'file', language: 'markdown', modifiedAt: host.state.nowMs,
      content: `# Scale document ${index}\n\nDistinct saved content for file ${index}.\n`,
    });
  }
  for (const document of MULTILINGUAL_DOCUMENTS) {
    names.push(document.name);
    host.state.workspace.files.set(`${folder}/${document.name}`, {
      name: document.name, path: `${folder}/${document.name}`, kind: 'file', language: 'markdown', modifiedAt: host.state.nowMs,
      content: `# ${document.heading}\n\n${document.text}\n`,
    });
  }
  const tabs: WorkspaceTabsState['tabs'] = [...names.slice(0, 24), ...MULTILINGUAL_DOCUMENTS.map((document) => document.name)]
    .map((name, index) => ({ id: `recovery-document-${index}`, kind: 'markdown', title: name,
      threadId: 'wt-main', path: `${folder}/${name}`, content: '', savedContent: '', metadata: null }));
  const serialized = serializeWorkspaceTabs({ tabs, activeId: tabs[0]!.id });
  // Seed only a fresh workspace. Reloads must consume the application's subsequent persisted state.
  await page.addInitScript((value) => {
    const key = 'exec:workspace-tabs:wt-main';
    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }, serialized);
}
