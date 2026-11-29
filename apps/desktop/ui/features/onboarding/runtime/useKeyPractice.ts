import { useEffect, useRef, useState } from 'react';

import type { PracticeKey } from '../model/voice-keys.js';

const MODIFIER_CODES: ReadonlySet<string> = new Set([
  'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
]);

const NONE: ReadonlySet<string> = new Set();

export interface KeyPractice {
  /** Modifier keys down right now, by `KeyboardEvent.code`. */
  pressed: ReadonlySet<string>;
  /** Latched once every key was held together for the hold time. Resets when the keys change. */
  done: boolean;
}

/**
 * Watches the modifier keys while a key step is open, so the keyboard picture can follow the person's hands.
 *
 * The native voice keys listen passively, so this window still receives the same key events.
 * Only modifiers are tracked, and the set clears on blur because a key released in another app
 * never sends this window its keyup. An empty `keys` list listens to nothing.
 */
export function useKeyPractice(keys: readonly PracticeKey[], holdMs: number): KeyPractice {
  const codes = keys.map((key) => key.code).join(',');
  // State is tagged with the keys it belongs to, so a new step starts clean without a reset effect.
  const [pressed, setPressed] = useState<{ codes: string; down: ReadonlySet<string> }>({ codes, down: NONE });
  const [doneFor, setDoneFor] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (codes === '') return undefined;
    const wanted = codes.split(',');
    const down = new Set<string>();
    const stopTimer = (): void => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    };
    const publish = (): void => {
      setPressed({ codes, down: new Set(down) });
      if (!wanted.every((code) => down.has(code))) {
        stopTimer();
        return;
      }
      if (holdMs === 0) {
        setDoneFor(codes);
      } else if (timer.current === null) {
        timer.current = window.setTimeout(() => {
          timer.current = null;
          setDoneFor(codes);
        }, holdMs);
      }
    };
    const onDown = (event: KeyboardEvent): void => {
      if (!MODIFIER_CODES.has(event.code) || down.has(event.code)) return;
      down.add(event.code);
      publish();
    };
    const onUp = (event: KeyboardEvent): void => {
      if (down.delete(event.code)) publish();
    };
    const onBlur = (): void => {
      down.clear();
      publish();
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      stopTimer();
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [codes, holdMs]);

  return {
    pressed: pressed.codes === codes ? pressed.down : NONE,
    done: codes !== '' && doneFor === codes,
  };
}
