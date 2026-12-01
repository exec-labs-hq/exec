import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { dictationAct } from '../../../platform/tauri/dictation.js';
import { useOnboardingActive } from '../../onboarding/public.js';
import { useDictationView } from '../runtime/useDictationView.js';
import { DictationDock } from './DictationDock.js';
import { NoticeHold } from './NoticeHold.js';

const DOCK_SLOT_ID = 'sidebar-voice-dock';

const findSlot = (): HTMLElement | null => (typeof document === 'undefined' ? null : document.getElementById(DOCK_SLOT_ID));

/**
 * Puts a take that happens inside Exec into the sidebar's voice dock, expanded or collapsed. The
 * shell decides when that is: it sends a pill here only while Exec has focus, and otherwise the
 * corner pill shows it. This draws nothing when there is no pill or no sidebar to hold it.
 */
export function DictationSidebarDock({ sidebarOpen }: { sidebarOpen: boolean }): React.JSX.Element | null {
  const onboarding = useOnboardingActive();
  const { pill } = useDictationView();
  const [slot, setSlot] = useState<HTMLElement | null>(findSlot);
  // The expanded and collapsed sidebars each own a slot, so look again when the sidebar changes.
  useLayoutEffect(() => { setSlot(findSlot()); }, [sidebarOpen, pill]);
  if (onboarding || pill === null || slot === null || !slot.isConnected) return null;
  const act = (action: Parameters<typeof dictationAct>[0]): void => void dictationAct(action).catch(() => undefined);
  return createPortal(
    // Only the unconfigured notice times itself out, so only it needs to wait for the reader.
    <NoticeHold
      active={pill === 'not_configured'}
      onHeldChange={(held) => act(held ? 'hold' : 'release')}
      onEscape={() => act('dismiss')}
    >
      <DictationDock pill={pill} collapsed={!sidebarOpen} onAction={act} />
    </NoticeHold>,
    slot,
  );
}
