import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Timeline } from 'exec-video/model';

const ipc = vi.hoisted(() => ({
  chooseFolder: vi.fn(async () => '/Users/test/Movies'),
  savePackage: vi.fn(async () => ({ folderName: 'launch-reel.exec-motion' })),
  startVideo: vi.fn(),
}));
vi.mock('../../../../platform/tauri/projects/picker.js', () => ({ pickFolder: ipc.chooseFolder }));
vi.mock('../../../../platform/tauri/studio/project-package.js', () => ({ studioVideoPackage: ipc.savePackage }));
vi.mock('../../../../platform/tauri/studio/export.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../platform/tauri/studio/export.js')>(),
  studioExportEstimate: vi.fn(async () => null),
  studioExportStart: ipc.startVideo,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: vi.fn(async () => () => {}) }));

import ExportPanel from '../components/export/ExportPanel.js';

const timeline: Timeline = {
  settings: { width: 1920, height: 1080, fps: 30 },
  tracks: [{ id: 'pictures', kind: 'video', name: 'Picture', order: 0, muted: false, locked: false, gainDb: 0 }],
  clips: [{
    id: 'hero', type: 'media', mediaKind: 'image', track: 'pictures', start: 0, dur: 180,
    inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    src: { hash: 'a'.repeat(40), ext: 'png' },
  }],
};

it('saves an editable project to the selected folder without starting a video render', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(<ExportPanel projectId="cp_11111111-2222-3333-4444-555555555555" clientId="client-1"
        projectTitle="Launch Reel" timeline={timeline} planHash="revision" onClose={() => {}} />);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="export-choose-folder"]')!.click());
    const save = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Save project folder')!;
    await act(async () => save.click());
    expect(ipc.savePackage).toHaveBeenCalledExactlyOnceWith({
      project_id: 'cp_11111111-2222-3333-4444-555555555555', client_id: 'client-1', folder: '/Users/test/Movies',
    });
    expect(ipc.startVideo).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
