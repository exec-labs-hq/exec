import { publishLoopsNotice } from '../../loops/public.js';
import { clearPersonalFocus, publishPersonalFocus, type TaskOpenOutcome } from '../../tasks/public.js';
import { resolveNotificationTarget } from '../api.js';
import { publishTasksNotice } from './tasks-notice.js';

/** Opaque IDs are resolved under the current account on every activation. */
export async function openNotification(
  id: string,
  navigate: (route: string) => void,
  isCurrent: () => boolean = () => true,
  openTask: (conversationId: string) => Promise<TaskOpenOutcome> = () => Promise.resolve('unavailable'),
): Promise<void> {
  try {
    const target = await resolveNotificationTarget(id);
    if (!isCurrent()) return;
    if (target.kind === 'loop_run') navigate(`loop-run:${target.loopId}:${target.runId}`);
    else if (target.kind === 'loop') navigate(`loop:${target.loopId}`);
    else if (target.kind === 'personal_chat') {
      // A personal chat is a Task, opened like one from the Tasks list. It is not a project thread.
      publishPersonalFocus(target);
      const outcome = await openTask(target.conversationId);
      if (!isCurrent() || outcome === 'superseded') return;
      if (outcome === 'declined' || outcome === 'failed') clearPersonalFocus();
      else if (outcome === 'unavailable') {clearPersonalFocus(); navigate('home'); publishTasksNotice('That task is no longer available.');}
    }
    else if (target.kind === 'personal_index') {navigate('home'); if (target.notice) publishTasksNotice(target.notice);}
    else {navigate('loops'); if (target.notice) publishLoopsNotice(target.notice);}
  } catch {
    if (isCurrent()) {navigate('home'); publishTasksNotice("Couldn't open this notice. Try again.");}
  }
}
