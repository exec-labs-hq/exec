import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A value the person changes here and a remote owner confirms a moment later, drawn without waiting.
 *
 * Why: the effort meter on the call pill is dragged. Each rung goes to the Console and comes back, so
 * while the thumb is already further along an answer for an earlier rung arrives. Taking it would pull
 * the thumb back a step and forward again, which replays the surge on the way. So while a pick of ours
 * is unconfirmed, answers that are not that pick are ignored; the confirmation clears it. If no
 * confirmation comes within `settleMs`, what the owner says wins, so the control cannot lie for long.
 */
export function useOptimisticValue<T>(value: T, settleMs = 1_500): [T, (next: T) => void] {
  const [shown, setShown] = useState(value);
  const waitingFor = useRef<{ value: T } | null>(null);
  const latest = useRef(value);
  latest.current = value;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (waitingFor.current !== null && waitingFor.current.value !== value) return;
    waitingFor.current = null;
    clearTimeout(timer.current);
    setShown(value);
  }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const choose = useCallback((next: T): void => {
    waitingFor.current = { value: next };
    setShown(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      waitingFor.current = null;
      setShown(latest.current);
    }, settleMs);
  }, [settleMs]);
  return [shown, choose];
}
