import type { PlanWorkContext } from '../../model/projector.js';

export function planWorkSentence(context: PlanWorkContext): string {
  const agent = context.agentLabel || 'The agent';
  const head = context.currentTask
    ? `${context.planTitle} / ${context.currentTask.execTaskId} ${context.currentTask.title}`
    : context.planTitle;
  switch (context.state) {
    case 'preparing': return context.drifted ? `${head} · The plan changed. ${agent} is getting ready.` : `${head} · ${agent} is getting the plan ready`;
    case 'working': return `${head} · ${agent} working`;
    case 'waiting': return `${head} · ${agent} needs your input`;
    case 'idle': return `${head} · ${agent} is idle`;
    case 'blocked': return context.blockedNote ? `${head} · Blocked · ${context.blockedNote}` : `${head} · Blocked`;
    case 'stopped': return `${head} · Agent stopped`;
  }
}
