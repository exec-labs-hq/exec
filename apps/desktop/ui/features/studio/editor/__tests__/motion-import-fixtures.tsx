import type { PropsWithChildren, ReactNode } from 'react';
import type { MotionImportPlan } from '../../../../platform/tauri/studio/motion-import.js';

export const SAMPLE_PLAN: MotionImportPlan = {
  title: 'Launch reel',
  snapshotHash: 'snap-abc123',
  canvas: { width: 1280, height: 720, fps: 30, durationSeconds: 61 },
  placements: [
    {
      id: 'p1', name: 'Hero intro', kind: 'composition', sourcePath: 'scenes/hero.html',
      startSeconds: 0, durationSeconds: 10, sourceInSeconds: 0, trackIndex: 0, sharedSource: true, beatsCount: 15,
    },
    {
      id: 'p2', name: 'Lower third', kind: 'root_overlay', sourcePath: 'index.html',
      startSeconds: 2, durationSeconds: 8, sourceInSeconds: 0, trackIndex: 1, sharedSource: false, beatsCount: 0,
    },
  ],
  soundtracks: [{ id: 'a1', path: 'audio/theme.mp3', startSeconds: 0, durationSeconds: 61, volume: 0.8 }],
  controls: [{ key: 'headline', label: 'Headline', type: 'text', scope: 'instance' }],
  unboundControls: [{ key: 'brandBlue', label: 'Brand blue', type: 'color' }],
  beatsCount: 15,
  warnings: [{ code: 'font_fallback', message: 'Fallback font used for display heading.' }],
  renderedFallback: { relativePath: 'renders/preview.mp4' },
};

export const TestModal = ({
    children, title, subtitle, footer, onSubmit, onClose, busy,
  }: PropsWithChildren<{
    title: string; subtitle?: string; footer?: ReactNode; onSubmit?: () => void; onClose: () => void; busy?: boolean;
  }>) => (
    <div role="dialog" aria-label={title} data-subtitle={subtitle ?? ''}>
      <form aria-busy={busy} onSubmit={(e) => { e.preventDefault(); if (!busy) onSubmit?.(); }}>
        <button type="button" aria-label="Close modal" onClick={onClose} />
        {children}
        {footer}
      </form>
    </div>
  );
