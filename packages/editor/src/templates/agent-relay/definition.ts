import type { TemplateDefinition } from '../types.js';

export const AGENT_RELAY_TEMPLATE: TemplateDefinition = {
  id: 'agent-relay',
  name: 'Agent Relay',
  blurb: 'Dispersed terminals connect to a shared status board. Review a request and see the whole workspace update.',
  aspect: '16:9',
  durationMs: 16000,
  scenes: [
    { track: 'main', block: 'agent-relay', name: 'Dispersed terminals', atMs: 0, durMs: 3200,
      params: { phase: 'scatter', headline: 'Parallel by design.', subtitle: 'Three sessions, each on a different track.' } },
    { track: 'main', block: 'agent-relay', name: 'Tether and gather', atMs: 3200, durMs: 4500,
      params: { phase: 'gather', headline: 'Bring it together.', subtitle: 'Connect scattered work in one place.' } },
    { track: 'main', block: 'agent-relay', name: 'Focus on a request', atMs: 7700, durMs: 4300,
      params: { phase: 'focus', headline: 'Decide in context.', subtitle: 'Find the session that needs input and review its work.' } },
    { track: 'main', block: 'agent-relay', name: 'Resolve and return', atMs: 12000, durMs: 4000,
      params: { phase: 'resolve', headline: 'Keep work moving.', subtitle: 'Act on the request and return to the updated overview.' } },
  ],
};
