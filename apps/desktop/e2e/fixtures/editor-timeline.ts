import type { Locator } from '@playwright/test';
import { buildTemplateOps, getTemplate } from '../../../../packages/editor/src/templates/index.js';
import { expect } from './test.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';

/** Populate the ready Editor through the real Studio child so playback and rendering use project media. */
export async function seedEditorCut(
  editor: Locator,
  host: PlaywrightTauriHost,
  cut: 'agent-platform' | 'agent-relay',
): Promise<string> {
  await expect(editor.getByTestId('timeline-dock')).toBeVisible();
  const project = [...host.studio.projectsById.values()].find((record) => record.editor);
  const source = getTemplate(cut);
  if (!project || !source) throw new Error(`Missing Editor fixture: ${cut}`);
  const ops = buildTemplateOps(source);
  const result = await host.studio.call('timeline.edit', {
    projectId: project.projectId, actor: 'agent:e2e-editor-fixture', ops,
  });
  expect(result).toMatchObject({ applied: ops.length });
  return project.projectId;
}
