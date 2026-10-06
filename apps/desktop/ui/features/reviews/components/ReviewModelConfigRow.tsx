import { AgentModelConfigRow, type AgentModelConfigRowProps } from '../../agents/public.js';
import type { ReviewAgentOption } from '../model/review-agent-options.js';
export type ReviewModelConfigRowProps = Omit<AgentModelConfigRowProps, 'agent'> & {agent: ReviewAgentOption};
export function ReviewModelConfigRow(props: ReviewModelConfigRowProps): React.JSX.Element {
  return <AgentModelConfigRow {...props} description={props.agent.kind === 'managed' ? 'Choose which model will evaluate your code.' : 'Configured natively inside your terminal environment.'} />;
}
