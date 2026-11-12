import { useEffect, useMemo, useState } from 'react';

import { VoiceCallPill } from '../features/voice/components/VoiceCallPill.js';
import { VoiceDestinationMenu } from '../features/voice/components/VoiceDestinationMenu.js';
import { VoiceMenuSlot } from '../features/voice/components/VoiceMenuSlot.js';
import { VoiceAgentMenu, VoiceModelMenu } from '../features/voice/components/VoicePickerPanels.js';
import { modelEffortLabel } from '../features/conversations/model-effort-public.js';
import { useCompanionMenu } from '../features/voice/runtime/useCompanionMenu.js';
import { useLingering } from '../features/voice/runtime/useLingering.js';
import { useTalkKeyCues } from '../features/voice/runtime/useTalkKeyCues.js';
import {
  companionAct,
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
  const talk = useTalkKeyCues();
  const choices = state?.choices ?? [];
  const agents = state?.agents ?? [];
  const models = state?.models ?? [];
  // A list with one entry offers nothing to choose, unless that entry is not the one in use yet.
  const onlyAgentInUse = agents.length === 1 && state?.agent?.harnessId === agents[0]?.id;
  const available = useMemo(
    () => ({ place: choices.length > 1, agent: agents.length > 0 && !onlyAgentInUse, model: models.length > 0 }),
    [choices.length, agents.length, onlyAgentInUse, models.length],
  );
  const menu = useCompanionMenu(available);
  const { reset } = menu;
  // The shell puts the window back with the call, so a menu left open goes with it.
  useEffect(() => { if (sent === null) reset(); }, [sent, reset]);
  if (state === null) return null;

  const act = (action: Parameters<typeof companionAct>[0]) => () => { void companionAct(action).catch(() => undefined); };
  const toggle = (kind: 'place' | 'agent' | 'model') => ({ open: menu.open?.kind === kind && !menu.open.closing, onToggle: () => menu.toggle(kind) });
  const current = models.find((model) => model.id === state.model);
  const effortLabel = state.effort ? modelEffortLabel(state.effort) : null;
  const pill = (
    <VoiceCallPill
      state={state.sessionState as SessionState}
      muted={state.muted}
      destinationLabel={state.destination}
      movesWindow
      agent={state.agent ?? null}
      lesson={state.lesson ?? null}
      endFailed={state.endFailed === true}
      talk={talk}
      picker={available.place ? toggle('place') : null}
      agentPicker={available.agent ? toggle('agent') : null}
      modelPicker={available.model && current ? {
        ...toggle('model'),
        modelName: current.name,
        efforts: current.efforts ?? [],
        effort: state.effort ?? null,
        effortLabel,
      } : null}
      onStopLesson={act('stop_lesson')}
      onOpenConsole={act('open_console')}
      onMuteChange={(muted) => act(muted ? 'mute' : 'unmute')()}
      onEnd={act('end')}
    />
  );
  // Each menu hangs from the pill on the side with room: the places from the left, where the destination
  // is, the agent and model from the right, where their buttons are, so which one is open is plain.
  const open = menu.open;
  const content = open === null ? null : open.kind === 'place' ? (
    <VoiceDestinationMenu choices={choices} selectedId={state.selected ?? null} onChoose={(id) => menu.pick('place', id)} />
  ) : open.kind === 'agent' ? (
    <VoiceAgentMenu agents={agents} selectedId={state.agent?.harnessId ?? null} onChoose={(id) => menu.pick('agent', id)} />
  ) : (
    <VoiceModelMenu
      models={models}
      selectedId={state.model ?? null}
      effort={state.effort ?? null}
      onChooseModel={(id) => menu.pick('model', id)}
      onChooseEffort={(id) => menu.pick('effort', id)}
    />
  );
  // The pill stays where it is while the window grows around it: it is the window's bottom when the menu is above it.
  const place = open?.side === 'above' ? 'justify-end' : open?.side === 'below' ? 'justify-start' : 'justify-center';
  return (
    <div className={`flex h-screen w-screen flex-col items-center p-2 ${place}`}>
      <div className="relative w-full">
        <div className={`flex w-full justify-center ${leaving ? 'pill-out' : 'pill-in'}`}>{pill}</div>
        {open === null ? null : (
          <VoiceMenuSlot key={open.kind} open={open} align={open.kind === 'place' ? 'start' : 'end'} onMeasure={menu.measure}>
            {content}
          </VoiceMenuSlot>
        )}
      </div>
    </div>
  );
}
