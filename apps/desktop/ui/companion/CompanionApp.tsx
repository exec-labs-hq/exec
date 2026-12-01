import { useEffect, useMemo, useRef, useState } from 'react';

import { VoiceCallPill } from '../features/voice/components/VoiceCallPill.js';
import { DictationTab } from '../features/voice/components/DictationTab.js';
import { NoticeHold } from '../features/voice/components/NoticeHold.js';
import { DictationNotConfiguredPill } from '../features/voice/components/DictationNotConfiguredPill.js';
import { VoiceLauncherPill } from '../features/voice/components/VoiceLauncherPill.js';
import { VoiceDestinationMenu } from '../features/voice/components/VoiceDestinationMenu.js';
import { VoiceMenuSlot } from '../features/voice/components/VoiceMenuSlot.js';
import { VoiceAgentMenu, VoiceModelMenu } from '../features/voice/components/VoicePickerPanels.js';
import { modelEffortLabel } from '../features/conversations/model-effort-public.js';
import { useCompanionMenu, type MenuView } from '../features/voice/runtime/useCompanionMenu.js';
import { useDictationView } from '../features/voice/runtime/useDictationView.js';
import { useCompanionCorner } from '../features/voice/runtime/useCompanionCorner.js';
import { useCompanionDrag } from '../features/voice/runtime/useCompanionDrag.js';
import { useLingering } from '../features/voice/runtime/useLingering.js';
import { useTalkKeyCues } from '../features/voice/runtime/useTalkKeyCues.js';
import {
  companionAct,
  companionDrag,
  companionState,
  onCompanionState,
  type CompanionState,
} from '../platform/tauri/companion.js';
import type { SessionState } from '../platform/tauri/event-contract.js';

/** How long the pill takes to fade out. The shell keeps the window up a little longer (`window::EXIT`). */
export const PILL_EXIT_MS = 180;

/**
 * The call pill in its own small window, drawn from what the Console last sent.
 * It owns no call state: every control is passed back to the Console.
 */
export function CompanionApp(): React.JSX.Element | null {
  const [sent, setSent] = useState<CompanionState | null>(null);
  const [idleReset, setIdleReset] = useState(0);
  const corner = useCompanionCorner();
  const dragging = useCompanionDrag();
  const dictation = useDictationView();

  useEffect(() => {
    let current = true;
    let unlisten: (() => void) | undefined;
    // Listen first, then ask once. Any event is newer than the answer, so once one has arrived
    // (even a hide) the answer is dropped and can neither roll back nor resurrect the call.
    let heardEvent = false;
    void (async () => {
      const stop = await onCompanionState((next) => {
        if (!current) return;
        heardEvent = true;
        setSent(next);
        if (next === null) setIdleReset((count) => count + 1);
      });
      if (!current) {
        stop();
        return;
      }
      unlisten = stop;
      const initial = await companionState().catch(() => null);
      if (current && !heardEvent && initial !== null) setSent(initial);
    })();
    return () => {
      current = false;
      unlisten?.();
    };
  }, []);

  // The pill fades out when the call ends instead of cutting, so it is drawn a moment past its state.
  const { value: state, leaving } = useLingering(sent, PILL_EXIT_MS);
  const { value: dictationNotConfigured, leaving: dictationNotConfiguredLeaving } = useLingering(
    dictation.pill === 'not_configured' ? true : null,
    PILL_EXIT_MS,
  );
  const talk = useTalkKeyCues();
  const choices = state?.choices ?? [];
  const agents = state?.agents ?? [];
  const models = state?.models ?? [];
  // A list with one entry offers nothing to choose, unless that entry is not the one in use yet.
  const onlyAgentInUse = agents.length === 1 && state?.agent?.harnessId === agents[0]?.id;
  const available = useMemo(
    () => ({ place: true, agent: agents.length > 0 && !onlyAgentInUse, model: models.length > 0 }),
    [agents.length, onlyAgentInUse, models.length],
  );
  const menu = useCompanionMenu(available);
  const { reset, close } = menu;
  const agentTrigger = useRef<HTMLButtonElement>(null);
  // A button reads as pressed as soon as its menu is asked for, while the one it replaces is still on screen.
  const asked = menu.next ?? (menu.open?.closing ? null : menu.open);
  const agentMenuOpen = asked?.kind === 'agent';
  useEffect(() => {
    const trigger = agentTrigger.current;
    if (!agentMenuOpen || !trigger) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
      trigger.focus();
    };
    const doc = trigger.ownerDocument;
    doc.addEventListener('keydown', onKey);
    return () => doc.removeEventListener('keydown', onKey);
  }, [agentMenuOpen, close]);
  // The shell puts the window back with the call, so a menu left open goes with it.
  useEffect(() => { if (sent === null) reset(); }, [sent, reset]);
  if (state === null && dictationNotConfigured && (dictation.pill === null || dictation.pill === 'not_configured')) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-start p-2">
        <div className="relative w-full">
          <div className={dictationNotConfiguredLeaving ? 'pill-out' : undefined}>
            <DictationNotConfiguredPill dragging={dragging} />
          </div>
        </div>
      </div>
    );
  }
  if (state === null && dictation.pill !== null && corner !== null) return <DictationTab pill={dictation.pill} corner={corner} />;
  if (state === null) return corner === null ? null : <VoiceLauncherPill corner={corner} dragging={dragging} resetSignal={idleReset} onStart={() => companionAct('start_voice')} />;

  const act = (action: Parameters<typeof companionAct>[0]) => () => { void companionAct(action).catch(() => undefined); };
  const toggle = (kind: 'place' | 'agent' | 'model') => ({ open: asked?.kind === kind, onToggle: () => menu.toggle(kind) });
  const current = models.find((model) => model.id === state.model);
  const effortLabel = state.effort ? modelEffortLabel(state.effort) : null;
  const hasCallError = Boolean(state.callError);
  const pill = (
    <VoiceCallPill
      state={state.sessionState as SessionState}
      muted={state.muted}
      destinationLabel={state.destination}
      destinationChoice={choices.find(choice => choice.id === state.selected) ?? null}
      movesWindow
      dragging={dragging}
      agent={state.agent ?? null}
      lesson={state.lesson ?? null}
      endFailed={state.endFailed === true}
      callError={state.callError}
      errorKind={state.callErrorKind}
      configurationPending={state.configurationPending === true}
      configurationError={state.configurationError}
      talk={talk}
      picker={!hasCallError && available.place ? toggle('place') : null}
      agentPicker={!hasCallError && available.agent ? { ...toggle('agent'), triggerRef: agentTrigger } : null}
      modelPicker={!hasCallError && available.model && current ? {
        ...toggle('model'),
        modelName: current.name,
        efforts: current.efforts ?? [],
        effort: state.effort ?? null,
        effortLabel,
      } : null}
      onStopLesson={act('stop_lesson')}
      onOpenConsole={act('open_console')}
      onWindowDrag={companionDrag}
      onRetryVoice={act('retry_voice')}
      onDismissError={act('dismiss_error')}
      onMuteChange={(muted) => act(muted ? 'mute' : 'unmute')()}
      onEnd={act('end')}
    />
  );
  // Each menu hangs from the pill on the side with room: the places from the left, where the destination
  // is, the agent and model from the right, where their buttons are, so which one is open is plain.
  const { open, next } = menu;
  const content = (view: MenuView): React.JSX.Element => view === 'place' ? (
    <VoiceDestinationMenu choices={choices} selectedId={state.selected ?? null} onChoose={(id) => menu.pick('place', id)} onCreateBot={act('open_bots')} />
  ) : view === 'agent' ? (
    <VoiceAgentMenu agents={agents} selectedId={state.agent?.harnessId ?? null} onChoose={(id) => { menu.pick('agent', id); agentTrigger.current?.focus(); }} />
  ) : (
    <VoiceModelMenu
      models={models}
      selectedId={state.model ?? null}
      effort={state.effort ?? null}
      view={view}
      onViewChange={menu.show}
      onChooseModel={(id) => menu.pick('model', id)}
      onChooseEffort={(id) => menu.pick('effort', id)}
    />
  );
  // The pill stays where it is while the window grows around it: it is the window's bottom when the menu is above it.
  const place = open?.side === 'above' ? 'justify-end' : 'justify-start';
  return (
    <div className={`flex h-screen w-screen flex-col items-center p-2 ${place}`}>
      <div className="relative w-full">
        {/* Call controls must paint immediately even while a background WebKit animation clock pauses. */}
        <div className={leaving ? 'pill-out' : undefined}>
          {hasCallError ? (
            // The Console times this error out; it waits while the pointer or focus is on the pill.
            <NoticeHold active onHeldChange={(held) => act(held ? 'hold_error' : 'release_error')()} onEscape={act('dismiss_error')}>
              {pill}
            </NoticeHold>
          ) : pill}
        </div>
        {open === null ? null : (
          <VoiceMenuSlot key={open.view} open={open} align={open.kind === 'place' ? 'start' : 'end'} onMeasure={menu.measure}>
            {content(open.view)}
          </VoiceMenuSlot>
        )}
        {/* Out of sight until the window has room for it, and then it takes the open menu's place. */}
        {next === null ? null : (
          <VoiceMenuSlot key={`next-${next.view}`} open={next} align={next.kind === 'place' ? 'start' : 'end'} onMeasure={menu.measureNext}>
            {content(next.view)}
          </VoiceMenuSlot>
        )}
      </div>
    </div>
  );
}
