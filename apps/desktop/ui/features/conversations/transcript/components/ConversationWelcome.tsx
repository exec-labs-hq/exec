import { WorkspaceWelcomeCard } from '../../../../components/WorkspaceWelcomeCard.js';
import { WelcomeSuggestions } from './WelcomeSuggestions.js';

/** The same first-message surface for a draft tab and an empty saved chat. */
export function ConversationWelcome({ onCompose }: { onCompose?: (prompt: string) => void }): React.JSX.Element {
  return (
    <div className="my-auto w-full py-6">
      <WorkspaceWelcomeCard
        title="Ready when you are"
        description="Pick a suggestion or describe what you want to build."
      >
        {onCompose && <WelcomeSuggestions onSelect={onCompose} />}
      </WorkspaceWelcomeCard>
    </div>
  );
}
