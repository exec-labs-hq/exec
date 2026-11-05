import { useCallback, useEffect, useRef } from 'react';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { on } from '../../../platform/tauri/events.js';
import { clearPersonalFocus, type TaskOpenOutcome } from '../../tasks/public.js';
import { openNotification } from './openNotification.js';

/** Every completion belongs to the account that initiated it. Native events
 * drain the authenticated queue instead of trusting the broadcast payload. */
export function useNotificationOpener(
  userId: string | null,
  navigate: (route: string) => void,
  openTask: (conversationId: string) => Promise<TaskOpenOutcome>,
  native = false,
) {
  const mounted = useRef(true);
  const sequence = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current += 1; };
  }, []);
  const account = useRef({userId, epoch: 0});
  if (account.current.userId !== userId) {account.current = {userId, epoch: account.current.epoch + 1}; clearPersonalFocus();}
  const navigation = useRef(navigate); navigation.current = navigate;
  const tasks = useRef(openTask); tasks.current = openTask;
  const open = useCallback((id: string) => {
    const receipt = account.current;
    if (!receipt.userId || !mounted.current) return Promise.resolve();
    const request = ++sequence.current;
    return openNotification(
      id,
      (route) => navigation.current(route),
      () => mounted.current && account.current === receipt && sequence.current === request,
      (conversationId) => tasks.current(conversationId),
    );
  }, []);
  useEffect(() => {
    if (!native || !userId) return;
    let active = true;
    let draining = false;
    let again = false;
    const drain = async () => {
      if (draining) {again = true; return;}
      draining = true;
      try {
        for (let count = 0; active && count < 8; ++count) {
          const id: unknown = await invokeFinite('take_notification_activation');
          if (!active || typeof id !== 'string') break;
          await open(id);
        }
      } catch { /* The queue remains available after sign-in or reconnection. */ }
      finally {draining = false; if (active && again) {again = false; void drain();}}
    };
    const listener = on('exec://notification-activation', () => void drain());
    void drain();
    return () => {active = false; void listener.then((off) => off()).catch(() => undefined);};
  }, [native, open, userId]);
  return open;
}
