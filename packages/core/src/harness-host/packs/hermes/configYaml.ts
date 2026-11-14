/** Edit only the session copy's direct agent setting through YAML nodes. */
import { isMap, isScalar, parseDocument } from 'yaml';

export function applyEffortToHermesYaml(rawYaml: string, effort: string): string {
  const safeEffort = /^[a-z0-9_-]{1,32}$/i.test(effort) ? effort.toLowerCase() : 'medium';
  const document = parseDocument(rawYaml, { keepSourceTokens: true });
  if (document.errors.length > 0 || (document.contents !== null && !isMap(document.contents))) {
    throw new Error('Hermes configuration could not be read. Check its YAML formatting and try again.');
  }
  const agent = document.get('agent', true);
  if (agent !== undefined && !(isScalar(agent) && agent.value === null) && !isMap(agent)) {
    throw new Error('Hermes agent configuration must be a YAML mapping.');
  }
  const indent = isMap(agent) && agent.srcToken?.type === 'block-map' ? agent.srcToken.indent : 2;
  if (!isMap(agent)) document.set('agent', document.createNode({}));
  document.setIn(['agent', 'reasoning_effort'], safeEffort);
  return document.toString({ indent, lineWidth: 0 });
}
