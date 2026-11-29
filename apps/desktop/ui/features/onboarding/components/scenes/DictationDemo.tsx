import { DictationDock, VoiceWaveform } from '../../../voice/docks-public.js';
import type { OnboardingDictationState } from '../../runtime/useOnboardingDictation.js';
import { SceneComposer } from './SceneComposer.js';

export interface DictationDemoProps {
  dictation: OnboardingDictationState;
  keyLabel: string;
}

/**
 * Live dictation practice: hold the dictation key, speak, and watch the real transcript
 * land directly inside the editable input box.
 */
export function DictationDemo({ dictation, keyLabel }: DictationDemoProps): React.JSX.Element {
  const listening = dictation.pill === 'listening' || dictation.pill === 'warning';
  const active = listening || dictation.pill === 'transcribing';
  return (
    <div className="flex w-full flex-col items-center gap-3">
      <p className="type-hint normal-case tracking-normal text-muted-foreground">Try dictating into the input box</p>
      <div className="w-full">
        <SceneComposer
          text={dictation.text}
          onTextChange={dictation.setText}
          editable
          active={active}
          showActions={false}
          placeholder='Say something like "Hey, hello"'
          ariaLabel="Dictation input"
          layout="home"
        />
      </div>
      {dictation.pill ? (
        <div
          className={`voice-call-pill w-fit min-w-[250px] max-w-full rounded-dock border ${
            dictation.pill === 'failed' ? 'border-danger/30' : 'border-border'
          } bg-floating-panel p-2 shadow-floating`}
        >
          <div className="flex items-center gap-2 rounded-card bg-muted px-2.5 py-2">
            <div className="min-w-0 flex-1">
              <DictationDock pill={dictation.pill} collapsed={false} onAction={dictation.onAction} />
            </div>
            {listening && <VoiceWaveform listening />}
          </div>
        </div>
      ) : (
        <div
          data-testid="onboarding-idle-pill"
          className="inline-flex h-9 w-fit max-w-full items-center justify-center rounded-dock border border-border bg-floating-panel px-4 text-center shadow-floating"
        >
          <span className="truncate whitespace-nowrap type-hint normal-case tracking-normal text-muted-foreground">
            {`Hold ${keyLabel} and speak`}
          </span>
        </div>
      )}
    </div>
  );
}
