import type { OrchestrationMessage } from '../model/message.js';
import { QuestionCard, type QuestionCardProps } from './QuestionCard.js';

export interface AgentQuestionsProps {
  questions: readonly OrchestrationMessage[];
  /** Where the name of the row they belong to starts, so they line up beneath it. */
  insetPx: number;
  onAnswer: QuestionCardProps['onAnswer'];
}

/** What an agent is waiting to ask, with its answer controls, directly beneath that agent's row. */
export function AgentQuestions({ questions, insetPx, onAnswer }: AgentQuestionsProps): React.JSX.Element {
  return (
    <div role="group" aria-label="Questions" style={{ paddingLeft: insetPx }} className="flex flex-col gap-2 pb-2 pr-3">
      {questions.map((question) => (
        <div key={question.messageId}>
          <p className="whitespace-pre-wrap break-words type-caption text-foreground">{question.text}</p>
          <QuestionCard question={question} onAnswer={onAnswer} />
        </div>
      ))}
    </div>
  );
}
