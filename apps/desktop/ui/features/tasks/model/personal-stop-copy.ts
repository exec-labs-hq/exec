import type { StopConfirmationCopy, StopPreview } from '../../orchestration/public.js';

/** Everyday wording for stopping a chip, sized from the daemon's own preview. */
export function personalStopCopy(preview: StopPreview, title: string): StopConfirmationCopy {
  const related = Math.max(0, preview.activeDescendantCount);
  return {
    title: 'Stop this work?',
    paragraphs: [
      `${title} will stop.`,
      related === 0 ? 'Nothing else is running under it.'
        : `${related} related ${related === 1 ? 'item' : 'items'} of work will stop too.`,
      'Anything already made is kept.',
    ],
    actionLabel: related === 0 ? 'Stop work' : 'Stop all related work',
    pendingActionLabel: 'Stopping...',
  };
}
