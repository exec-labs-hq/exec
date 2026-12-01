import { Icon } from '@astryxdesign/core/Icon';

import { CheckGlyph, CopyGlyph, SettingsGlyph, WarningGlyph } from '../../../components/icons/index.js';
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
  const glyph = pill === 'inserted' ? CheckGlyph : pill === 'no_field' ? CopyGlyph : pill === 'not_configured' ? SettingsGlyph : WarningGlyph;
  const settling = pill === 'inserted' || pill === 'no_field';
  return <span key={pill} className={settling ? 'dictation-tab-settle flex' : 'flex'}><Icon icon={glyph} size="xsm" color="inherit" /></span>;
}

/**
 * Dictation in the voice tab's own corner window. The tab keeps its size, corner and look; its face
 * gives way to one small mark for the state, with no text. Clicking a failure retries while its
 * audio is available, then dismisses the warning once the retry window has passed.
 */
export function DictationTab({ pill, corner }: { pill: DictationPillName; corner: CompanionCorner }): React.JSX.Element {
  const action = pill === 'failed' ? 'retry' : pill === 'failed_expired' ? 'dismiss' : pill === 'not_configured' ? 'open_settings' : null;
  const label = action === 'retry' ? 'Try dictation again' : action === 'open_settings' ? 'Open Settings to configure dictation' : 'Dismiss dictation error';
  const face = (
    <span aria-hidden="true" className={`dictation-tab-face flex size-full items-center justify-center ${pill === 'warning' ? 'text-warning' : 'text-launcher-foreground'}`}>
      <TabFace pill={pill} />
    </span>
  );
  return (
    <>
      <div className={`voice-launcher absolute h-8 w-10 overflow-hidden ${action ? '' : 'p-1'}`} data-corner={corner} data-dragging={false}>
        {action ? (
          <button
            type="button"
            aria-label={label}
            title={label}
            onClick={() => void dictationAct(action).catch(() => undefined)}
            className="absolute inset-0 flex cursor-pointer items-center justify-center p-1 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-launcher-foreground"
          >
            {face}
          </button>
        ) : face}
      </div>
      <span className="sr-only" role="status">{DICTATION_SPOKEN[pill]}</span>
    </>
  );
}
