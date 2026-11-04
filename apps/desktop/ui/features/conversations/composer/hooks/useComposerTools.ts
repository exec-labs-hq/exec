import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';

import { pickAttachments } from '../../../../platform/tauri/attachments/picker.js';
import type { ComposerSwarmPort } from '../model/composer-ports.js';
import type { ComposerSendError } from './useComposerSubmissionState.js';

interface UseComposerToolsOptions {
  addPaths: (paths: string[]) => void;
  /** Absent where the chat has no Swarm switch; the menu then offers files only. */
  swarm: ComposerSwarmPort | undefined;
  onError: (error: ComposerSendError) => void;
}

export interface ComposerToolsButtonProps {
  open: boolean;
  panelId: string;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
}

export interface ComposerToolsPanelProps {
  open: boolean;
  panelId: string;
  rootRef: RefObject<HTMLDivElement | null>;
  /** `null` where the chat has no Swarm switch. */
  swarmOn: boolean | null;
  swarmDisabledReason?: string | null;
  onAddFiles: () => void;
  onToggleSwarm: () => void;
}

/** Owns the prompt box's "+" menu: when it is open, and what each of its two rows does. */
export function useComposerTools({ addPaths, swarm, onError }: UseComposerToolsOptions): {
  button: ComposerToolsButtonProps;
  panel: ComposerToolsPanelProps;
  /** Turns Swarm off from the chip; absent while Swarm is off or not offered. */
  disableSwarm: (() => void) | undefined;
  /** A Swarm change that could not be saved, for the composer's status strip. */
  swarmError: ComposerSendError | null;
  dismissSwarmError: () => void;
} {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const onAddFiles = useCallback((): void => {
    setOpen(false);
    pickAttachments().then(
      (paths) => { if (paths.length > 0) addPaths(paths); },
      () => onError({ title: "Couldn't add files", message: 'The file chooser could not open. Try again.', text: '' }),
    );
  }, [addPaths, onError]);

  const onChange = swarm?.onChange;
  const swarmOn = swarm ? swarm.enabled : null;
  return {
    button: { open, panelId, buttonRef, onToggle: () => {
      if (!open) swarm?.refreshAvailability?.();
      setOpen((current) => !current);
    } },
    panel: {
      open,
      panelId,
      rootRef,
      swarmOn,
      swarmDisabledReason: swarm?.disabledReason,
      onAddFiles,
      // The chip is the confirmation, so choosing Swarm closes the menu.
      onToggleSwarm: () => { if (!swarm?.disabledReason) onChange?.(!swarmOn); setOpen(false); },
    },
    disableSwarm: onChange && swarmOn ? () => { if (!swarm?.disabledReason) onChange(false); } : undefined,
    swarmError: swarm?.error ? { title: "Couldn't change Swarm", message: swarm.error, text: '' } : null,
    dismissSwarmError: swarm?.clearError ?? (() => undefined),
  };
}
