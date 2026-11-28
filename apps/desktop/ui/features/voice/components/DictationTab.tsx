import { Icon } from '@astryxdesign/core/Icon';

import { CheckGlyph, CopyGlyph, WarningGlyph } from '../../../components/icons/index.js';
import { dictationAct, type DictationPillName } from '../../../platform/tauri/dictation.js';
import type { CompanionCorner } from '../../../platform/tauri/companion.js';
import { DICTATION_SPOKEN } from '../model/dictation-copy.js';

/** One small monochrome mark per state, in the tab's own foreground. */
function TabFace({ pill }: { pill: DictationPillName }): React.JSX.Element {
  if (pill === 'listening' || pill === 'warning') {
    return <span className="flex h-2.5 items-center gap-[2px]">{[0, 1, 2, 3].map((index) => <span key={index} className="dictation-tab-bar" />)}</span>;
  }
  if (pill === 'transcribing') {
    return <span className="flex items-center gap-[3px]">{[0, 1, 2].map((index) => <span key={index} className="dictation-tab-dot" />)}</span>;
  }
  const glyph = pill === 'inserted' ? CheckGlyph : pill === 'no_field' ? CopyGlyph : WarningGlyph;
  return <span key={pill} className="dictation-tab-settle flex"><Icon icon={glyph} size="xsm" color="inherit" /></span>;
}

/**
 * Dictation in the voice tab's own corner window. The tab keeps its size, corner and look; its face
 * gives way to one small mark for the state, with no text. After a failure the tab tries again when
 * clicked, and Escape dismisses it.
 */
export function DictationTab({ pill, corner }: { pill: DictationPillName; corner: CompanionCorner }): React.JSX.Element {
  const face = (
    <span aria-hidden="true" className={`dictation-tab-face flex size-full items-center justify-center ${pill === 'warning' ? 'text-warning' : 'text-launcher-foreground'}`}>
      <TabFace pill={pill} />
    </span>
  );
  return (
    <>
      <div className="voice-launcher absolute h-8 w-10 overflow-hidden p-1" data-corner={corner} data-dragging={false}>
        {pill === 'failed' ? (
          <button type="button" aria-label="Try dictation again" onClick={() => void dictationAct('retry').catch(() => undefined)} className="size-full cursor-pointer">
            {face}
          </button>
        ) : face}
      </div>
      <span className="sr-only" role="status">{DICTATION_SPOKEN[pill]}</span>
    </>
  );
}
