import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExportViewer from '../components/export/ExportViewer.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-2222-3333-4444-555555555555';
const HANDLE = 'a'.repeat(64);

describe('SL16 ExportViewer lifecycle and deterministic <video> decoder release', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('binds exec-studio:// export handle and deterministically releases <video> decoder on close', async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const onClose = vi.fn();

    try {
      await act(async () => {
        root.render(
          <ExportViewer
            projectId={PROJECT_ID}
            handle={HANDLE}
            fileName="launch.mp4"
            onReveal={() => {}}
            onClose={onClose}
          />,
        );
      });
      const video = host.querySelector('video')!;
      expect(video).not.toBeNull();
      expect(video.controls).toBe(true);
      expect(video.getAttribute('src')).toBe(`exec-studio://${PROJECT_ID}/export/${HANDLE}.mp4`);

      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="export-viewer-close"]')!.click();
      });
      expect(pauseSpy).toHaveBeenCalled();
      expect(video.getAttribute('src')).toBeNull();
      expect(loadSpy).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      pauseSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });
});
