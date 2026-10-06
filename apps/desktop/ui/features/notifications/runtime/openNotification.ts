import { publishLoopsNotice } from '../../loops/public.js';
import { resolveNotificationTarget } from '../api.js';

/** Opaque IDs are resolved under the current account on every activation. */
export async function openNotification(id: string, navigate: (route: string) => void, isCurrent: () => boolean = () => true): Promise<void> {
  try {
    const target = await resolveNotificationTarget(id);
    if (!isCurrent()) return;
    if (target.kind === 'loop_run') navigate(`loop-run:${target.loopId}:${target.runId}`);
    else if (target.kind === 'loop') navigate(`loop:${target.loopId}`);
    else {navigate('loops'); if (target.notice) publishLoopsNotice(target.notice);}
  } catch {
    if (isCurrent()) {navigate('loops'); publishLoopsNotice("Couldn't open this notice. Try again.");}
  }
}
