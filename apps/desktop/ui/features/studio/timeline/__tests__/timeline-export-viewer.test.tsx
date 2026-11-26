import { act, StrictMode } from 'react';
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

  it('binds the media source after StrictMode cleanup and when a different export opens', async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const renderStrictViewer = (handle: string) => root.render(
      <StrictMode>
        <ExportViewer projectId={PROJECT_ID} handle={handle} fileName="launch.mp4" onReveal={() => {}} onClose={() => {}} />
      </StrictMode>,
    );

    try {
      for (const handle of [HANDLE, 'b'.repeat(64)]) {
        await act(async () => renderStrictViewer(handle));
        expect(host.querySelector('video')?.getAttribute('src')).toBe(
          `exec-studio://${PROJECT_ID}/export/${handle}.mp4`,
        );
      }
    } finally {
      pause.mockRestore();
      load.mockRestore();
    }
  });

  it('calls the latest onClose exactly once from the close button', async () => {
    const first = vi.fn();
    const latest = vi.fn();
    await act(async () => renderViewer(first));
    await act(async () => renderViewer(latest));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="export-viewer-close"]')!.click();
    });
    expect(latest).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  const renderViewer = (onClose: () => void) => root.render(
    <ExportViewer projectId={PROJECT_ID} handle={HANDLE} fileName="launch.mp4" onReveal={() => {}} onClose={onClose} />,
  );

  it('keeps playing when the parent re-renders with a new onClose (an inline arrow must not release the decoder)', async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    try {
      await act(async () => renderViewer(() => {}));
      const video = host.querySelector('video')!;
      const src = video.getAttribute('src');
      for (let i = 0; i < 3; i += 1) await act(async () => renderViewer(() => {}));
      expect(host.querySelector('video')).toBe(video);
      expect(video.getAttribute('src')).toBe(src);
      expect(pauseSpy).not.toHaveBeenCalled();
      expect(loadSpy).not.toHaveBeenCalled();
    } finally {
      pauseSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });

  it('releases the decoder when the viewer unmounts without a close click', async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const first = vi.fn();
    const latest = vi.fn();
    try {
      await act(async () => renderViewer(first));
      await act(async () => renderViewer(latest));
      const video = host.querySelector('video')!;
      await act(async () => root.unmount());
      expect(video.getAttribute('src')).toBeNull();
      expect(pauseSpy).toHaveBeenCalled();
      expect(loadSpy).toHaveBeenCalled();
      root = createRoot(host);
    } finally {
      pauseSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });
});
