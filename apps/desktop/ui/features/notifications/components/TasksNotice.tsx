import { useEffect, useState } from 'react';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { subscribeTasksNotice } from '../runtime/tasks-notice.js';

/** Projects unavailable or failed notification-open feedback into the window Toast layer. */
export function TasksNotice(): React.JSX.Element | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => subscribeTasksNotice(setText), []);
  if (!text) return null;
  return <ErrorNotice title={text} onDismiss={() => setText(null)} />;
}
