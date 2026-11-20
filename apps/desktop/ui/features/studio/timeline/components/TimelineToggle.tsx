import { Film } from 'lucide-react';
import type { ProjectDoc } from '@exec-studio/sync';
import { ChromeButton } from '../../components/chrome/ChromeButton.js';
import { CHROME_BAR } from '../../components/chrome/chrome-bar.js';
import { useTimelineDockState } from '../runtime/useTimelineDockState.js';

export interface TimelineToggleProps {
  readonly project: ProjectDoc | null;
  readonly open: boolean;
  readonly onToggle?: (() => void) | undefined;
}

export function TimelineToggle({ project, open, onToggle }: TimelineToggleProps) {
  const projectId = String(project?.meta.get('id') ?? '');
  const { eligible } = useTimelineDockState(projectId, project);
  if (!eligible) return null;

  return (
    <div className={CHROME_BAR}>
      <ChromeButton
        size="barText"
        aria-label="Toggle timeline"
        aria-pressed={open}
        tooltip="Timeline"
        tone={open ? 'pressed' : 'quiet'}
        onClick={() => onToggle?.()}
      >
        <Film size={14} />
        <span>Timeline</span>
      </ChromeButton>
    </div>
  );
}
