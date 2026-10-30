export function workerOutcomeCopy(liveness?: string, failureCode?: string | null): {
  heading: string; description: string; guidance: string | null;
} {
  if (liveness === 'failed' || failureCode) {
    if (failureCode === 'unsupported_capability') return {
      heading: "This agent couldn't start",
      description: "This agent doesn't support the capabilities this task needs.",
      guidance: 'Choose a different agent in the parent chat, then delegate this task again.',
    };
    const descriptions: Record<string, string> = {
      agent_unavailable: 'This agent is currently unavailable.',
      rate_limited: 'This agent has reached its usage limit for now.',
      app_restart: 'Exec restarted before this agent could finish.',
      terminated_by_signal: 'The agent stopped before completing this task.',
      interrupted_before_start: 'This task was interrupted before the agent could start.',
      task_dispatch_failed: "The task couldn't be delivered to this agent.",
      role_removed: 'The agent role used for this task is no longer available.',
    };
    return {
      heading: 'This task needs attention',
      description: failureCode && Object.hasOwn(descriptions, failureCode) ? descriptions[failureCode]! : "The agent couldn't complete this task.",
      guidance: 'Review any report and changes before trying again from the parent chat.',
    };
  }
  if (liveness === 'ready') return { heading: 'Task completed', description: 'The agent finished its delegated task.', guidance: null };
  if (liveness === 'needs_parent') return { heading: 'This agent needs your input', description: 'Open the parent chat to review what the agent needs to continue.', guidance: null };
  if (liveness === 'stopping') return { heading: 'Stopping this task', description: 'The agent is finishing its current work before stopping.', guidance: null };
  if (liveness === 'queued') return { heading: 'Waiting for an agent', description: 'This task will start automatically when an agent slot is available.', guidance: null };
  if (liveness === 'starting' || liveness === 'working' || liveness === 'quiet' || liveness === 'waiting_for_children') {
    return { heading: 'Preparing this conversation', description: 'The conversation will appear here when the agent is ready.', guidance: null };
  }
  if (liveness === 'stopped') return { heading: 'Task stopped', description: 'This agent is no longer working on the task.', guidance: 'You can review its progress from the parent chat.' };
  return { heading: 'Agent details', description: 'Open the parent chat to review the latest status of this task.', guidance: null };
}
