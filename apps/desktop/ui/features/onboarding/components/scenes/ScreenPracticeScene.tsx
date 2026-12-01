import { useEffect, useMemo, useRef } from 'react';

import { ModeToggle } from '../../../../components/ModeToggle.js';
import { EditGlyph, SelectionGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import { metrics } from '../../../../platform/metrics/index.js';
import { voiceSettingsGet, voiceSettingsSet } from '../../../../platform/tauri/voice-settings.js';
import { ThreadAssistantMessage, TranscriptItem } from '../../../conversations/transcript/scenes-public.js';
import { SCREEN_REPORT, type ScreenPoint, type ScreenTool } from '../../model/screen-practice.js';
import { keysLabel, type PracticeKey } from '../../model/voice-keys.js';
import { screenPracticeImage } from '../../runtime/screen-practice-image.js';
import { isOnboardingVoiceLive, useOnboardingVoice } from '../../runtime/useOnboardingVoice.js';
import { useScreenPractice } from '../../runtime/useScreenPractice.js';
import { userMessage } from './ledger.js';
import { KeyboardScene } from './KeyboardScene.js';
import { PracticeBrowser } from './PracticeBrowser.js';
import { PracticeCallBell } from './PracticeCallBell.js';
import { ScreenPracticeMark } from './ScreenPracticeMark.js';

const TOOLS = [
  { value: 'pencil', label: 'Magic Pencil', glyph: EditGlyph },
  { value: 'area', label: 'Select Area', glyph: SelectionGlyph },
] as const;

export function ScreenPracticeScene({ available, ossKeyPending = false, keys, pressed, screenTool = 'pencil' }: {
  available: boolean;
  ossKeyPending?: boolean;
  keys: readonly PracticeKey[];
  pressed: ReadonlySet<string>;
  screenTool?: ScreenTool;
}): React.JSX.Element {
  const practice = useScreenPractice(screenTool);
  const { clear } = practice;
  const mountedRef = useRef(true);
  const saveSeqRef = useRef(0);
  useEffect(() => () => { mountedRef.current = false; }, []);
  const talkKeys = keys.slice(0, 1);
  const talkKey = keysLabel(talkKeys);
  const talkHeld = keys[0] !== undefined && pressed.has(keys[0].code);
  const context = useMemo(() => voiceContext(practice.tool, practice.selection), [practice.tool, practice.selection]);
  const voice = useOnboardingVoice('screen_practice', available && !ossKeyPending, keys, context, () => {
    const draft = practice.finishCurrentDrag();
    return draft === null ? context : voiceContext(practice.tool, draft);
  });
  const hasReply = voice.replyText !== '';
  const voiceLive = isOnboardingVoiceLive(voice.sessionState);
  const hasMark = practice.points.length > 0;

  useEffect(() => {
    if (hasReply) clear();
  }, [hasReply, clear]);
  useEffect(() => {
    if (voiceLive || !hasMark) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      clear();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [voiceLive, hasMark, clear]);


  useEffect(() => {
    if (!voice.refusal) return;
    const message = voice.refusal === 'microphone_permission'
      ? 'Allow microphone access in System Settings to ask about a selection.'
      : 'Voice couldn’t use the selection. Try again.';
    showErrorToast(message, 'onboarding:screen-voice');
  }, [voice.refusal]);

  const mark = practice.tool === 'area' ? 'drag a box around a metric' : 'draw over a metric';
  let hint = `Hold ${talkKey} and ${mark}.`;
  if (!available) {
    hint = 'Turn on Voice in Settings to ask about a selection.';
  } else if (ossKeyPending) {
    hint = (talkHeld || practice.drawing || Boolean(context))
      ? 'Shortcut practiced - live speech turns on once you add your Gemini key.'
      : `Hold ${talkKey} and ${mark}. Go back to Connect your API keys, or add your Gemini API key in Settings > General, to turn on live speech.`;
  } else if (voice.handsFreeLocked && context) {
    hint = voice.screenContextShared ? 'Selection shared. Ask “What is this?”' : 'Sharing selection…';
  } else if (voice.handsFreeLocked) {
    hint = practice.tool === 'area' ? 'Drag a box around a metric, then ask about it.' : 'Draw over a metric, then ask about it.';
  } else if (talkHeld && (practice.drawing || context)) {
    hint = 'Ask “What is this?” and let go to send.';
  } else if (context && !talkHeld) {
    hint = `Hold ${talkKey} to ask about this selection.`;
  }

  const selectTool = (next: ScreenTool): void => {
    if (next === practice.tool) {
      practice.select(next);
      return;
    }
    if ((voice.handsFreeLocked && Boolean(context)) || voice.screenContextShared) {
      voice.endCall();
    }
    practice.select(next);
    const seq = ++saveSeqRef.current;
    void voiceSettingsGet()
      .then(({ preferences }) => {
        if (!mountedRef.current || saveSeqRef.current !== seq) return;
        return voiceSettingsSet({ ...preferences, screenTool: next });
      })
      .catch(() => undefined);
  };
  const tools = (
    <ModeToggle<ScreenTool>
      ariaLabel="Screen tools" value={practice.tool} items={TOOLS} onChange={selectTool} showLabels className="w-55"
    />
  );
  return (
    <div className="size-full min-h-0">
      <PracticeBrowser
        title="Browser"
        path="checkout/report"
        bell={<PracticeCallBell voice={voice} keyLabel={talkKey} />}
        tools={tools}
        keyboard={<KeyboardScene targets={talkKeys} pressed={pressed} />}
      >
        <div className="mx-auto w-full max-w-[520px] px-5 pt-6 pb-5">
          <h2 className="type-display font-semibold tracking-tight text-foreground">Checkout performance</h2>
          <div
            role="group" aria-label="Report selection" tabIndex={-1}
            className="relative mt-4 cursor-crosshair touch-none select-none rounded-sm border border-border outline-none"
            onPointerDown={practice.begin} onPointerMove={practice.move} onPointerUp={practice.finish}
            onPointerCancel={practice.cancel} onLostPointerCapture={practice.cancel}
          >
            <dl className="divide-y divide-border type-caption">
              {SCREEN_REPORT.map(({ label, value }) => (
                <div key={label} className="flex min-h-10 items-center justify-between gap-2 px-3">
                  <dt className="font-medium text-foreground">{label}</dt>
                  <dd className="tabular-nums text-muted-foreground">{value}</dd>
                </div>
              ))}
            </dl>
            <ScreenPracticeMark points={practice.points} tool={practice.tool} dragging={practice.drawing} />
          </div>
          <p role="status" className="mt-3 min-h-9 type-caption text-muted-foreground">
            {hint}
          </p>
          <div aria-live="polite" className="quiet-scrollbar flex h-16 flex-col gap-2 overflow-y-auto">
            {(voice.draftText || voice.userText) && (
              <TranscriptItem item={userMessage('onboarding-screen-question', voice.draftText || voice.userText)} />
            )}
            {voice.replyText && <ThreadAssistantMessage content={voice.replyText} />}
          </div>
        </div>
      </PracticeBrowser>
    </div>
  );
}

function voiceContext(tool: ScreenTool, points: readonly ScreenPoint[]) {
  const image = screenPracticeImage(tool, points);
  return image ? {
    image,
    sent: () => metrics.inc('exec_ui_onboarding_screen_practice_total', { tool }),
  } : undefined;
}
