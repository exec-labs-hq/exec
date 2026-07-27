import type { TaskUpdatedPayload } from '../shared/events.js';

export function shouldRenderTaskToast(task: TaskUpdatedPayload): boolean {
  return !(
    task.task_id == null &&
    task.status === 'running' &&
    task.phase === 'planning' &&
    task.summary === 'Turn started'
  );
}
