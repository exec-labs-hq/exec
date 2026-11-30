import type { ReactNode } from 'react';

import { DictationDock, VoiceWaveform } from '../../../voice/docks-public.js';
import type { OnboardingDictationState } from '../../runtime/useOnboardingDictation.js';
import { PracticeBrowser, PracticeShortcut } from './PracticeBrowser.js';
import { SceneComposer } from './SceneComposer.js';

export interface DictationDemoProps {
  dictation: OnboardingDictationState;
  keyLabel: string;
  keyboard?: ReactNode;
}

/**
 * Live dictation practice: hold the dictation key, speak, and watch the real transcript
 * land directly inside the editable input box.
 */
export function DictationDemo({ dictation, keyLabel, keyboard }: DictationDemoProps): React.JSX.Element {
  const listening = dictation.pill === 'listening' || dictation.pill === 'warning';
  const active = listening || dictation.pill === 'transcribing';
  const bell = dictation.pill ? (
    <div
      className={`voice-call-pill w-62.5 max-w-full rounded-dock border ${
        dictation.pill === 'failed' || dictation.pill === 'failed_expired' ? 'border-danger/30' : 'border-border'
      } bg-floating-panel p-2 shadow-floating`}
    >
      <div className="flex items-center gap-2 rounded-card bg-muted px-2.5 py-2">
        <div className="min-w-0 flex-1">
          <DictationDock pill={dictation.pill} collapsed={false} onAction={dictation.onAction} />
        </div>
        {listening && <VoiceWaveform listening />}
      </div>
    </div>
  ) : <PracticeShortcut keyLabel={keyLabel} />;
  return (
    <PracticeBrowser title="Notes" path="notes" bell={bell} keyboard={keyboard}>
      <div className="mx-auto w-full max-w-[460px] px-5 pt-7 pb-10">
        <h2 className="type-display font-semibold tracking-tight text-foreground">Release notes</h2>
        <p className="mt-1 mb-4 type-caption text-muted-foreground">Draft the update for your team.</p>
        <SceneComposer
          text={dictation.text}
          onTextChange={dictation.setText}
          editable
          active={active}
          showActions={false}
          placeholder="Start with what changed…"
          ariaLabel="Dictation input"
          layout="home"
        />
      </div>
    </PracticeBrowser>
  );
}
