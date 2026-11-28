import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { RefreshGlyph, XGlyph } from '../../../components/icons/index.js';
import type { DictationAction, DictationPillName } from '../../../platform/tauri/dictation.js';
import { DICTATION_DETAIL, DICTATION_SPOKEN, DICTATION_WORDS } from '../model/dictation-copy.js';
import type { BarsState } from './VoiceBars.js';
import { VoiceStatusLine, VoiceStatusMark } from './VoiceStatusMark.js';

/** The voice call's mark, read for a take: live while heard or written, at rest once it is done. */
const BARS: Record<DictationPillName, BarsState> = {
  listening: 'listening',
  warning: 'listening',
  transcribing: 'working',
  inserted: 'resting',
  no_field: 'resting',
  failed: 'resting',
};

const focusRing = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';
const round = `flex shrink-0 items-center justify-center rounded-pill bg-muted text-foreground transition-colors duration-(--duration-fast) hover:bg-border-strong motion-reduce:transition-none ${focusRing}`;

interface Control { action: DictationAction; label: string; icon: IconType }

/** Only a take that can still change offers buttons; Escape does the same as Cancel. */
function controlsFor(pill: DictationPillName): readonly Control[] {
  if (pill === 'failed') return [{ action: 'retry', label: 'Try again', icon: RefreshGlyph }, { action: 'dismiss', label: 'Dismiss', icon: XGlyph }];
  if (pill === 'transcribing') return [{ action: 'dismiss', label: 'Cancel', icon: XGlyph }];
  return [];
}

/**
 * Dictation in the sidebar while Exec is in front, drawn exactly like the voice call dock: the same
 * status mark and status line, a quiet detail row, and round buttons only while there is something
 * to do. Collapsed, it is the mark with its buttons stacked under it.
 */
export function DictationDock({ pill, collapsed, onAction }: {
  pill: DictationPillName;
  collapsed: boolean;
  onAction: (action: DictationAction) => void;
}): React.JSX.Element {
  const mark = { bars: BARS[pill], unheard: pill === 'warning', error: pill === 'failed' };
  const controls = controlsFor(pill);
  const renderControls = (placement?: 'end'): React.JSX.Element[] => controls.map(({ action, label, icon }) => (
    <Tooltip key={action} content={label} {...(placement ? { placement } : {})} hasHoverIndication={false}>
      <button type="button" aria-label={label} onClick={() => onAction(action)} className={`${round} ${placement ? 'size-8' : 'size-7'}`}>
        <Icon icon={icon} size="sm" color="inherit" />
      </button>
    </Tooltip>
  ));

  if (collapsed) {
    return (
      <div role="group" aria-label="Dictation" data-testid="dictation-dock-collapsed" className="flex w-full select-none flex-col items-center gap-2 px-2">
        <Tooltip content={`${DICTATION_WORDS[pill]} - ${DICTATION_DETAIL[pill]}`} placement="end" hasHoverIndication={false}>
          <span><VoiceStatusMark {...mark} size="md" /></span>
        </Tooltip>
        <span className="sr-only" role="status">{DICTATION_SPOKEN[pill]}</span>
        {renderControls('end')}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Dictation" data-testid="dictation-dock" className="flex w-full select-none flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <VoiceStatusMark {...mark} size="sm" />
        <VoiceStatusLine text={DICTATION_WORDS[pill]} arming={false} className="flex-1 text-foreground" />
        {controls.length > 0 ? <div className="flex shrink-0 items-center gap-1">{renderControls()}</div> : null}
      </div>
      <span className="truncate type-micro text-muted-foreground">{DICTATION_DETAIL[pill]}</span>
      <span className="sr-only">{DICTATION_SPOKEN[pill]}</span>
    </div>
  );
}
