import { RepositoriesGlyph, RepoGlyph } from '../../../components/icons/index.js';
import { ContextToken } from '../../../components/ContextToken.js';
import { WorkspaceWelcomeCard } from '../../../components/WorkspaceWelcomeCard.js';
import { surfaceBottomInset } from '../../../features/conversations/public.js';
import { WelcomeSuggestions } from '../../../features/conversations/transcript/public.js';

export interface EmptyWorkspaceWelcomeProps {
  repositoryName?: string | null;
  branch?: string | null;
  onCompose?: (prompt: string) => void;
  bottomInset?: number;
}

/** Starting context before a worktree has an open tab. */
export function EmptyWorkspaceWelcome({ repositoryName, branch, onCompose, bottomInset = 0 }: EmptyWorkspaceWelcomeProps = {}): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 overflow-y-auto px-6 pt-10 sm:px-10" style={{ paddingBottom: surfaceBottomInset(bottomInset) }}>
      <h1 className="sr-only">Workspace</h1>
      <div className="mx-auto my-auto w-full">
        <WorkspaceWelcomeCard
          title="Your next idea starts here"
          description="Explore an idea, plan a change, or build something new."
          context={repositoryName || branch ? (
            <div className="flex max-w-full flex-wrap justify-center gap-1.5">
              {repositoryName && <ContextToken kind="Repository" label={repositoryName} icon={RepositoriesGlyph} />}
              {branch && <ContextToken kind="Branch" label={branch} icon={RepoGlyph} />}
            </div>
          ) : undefined}
        >
          {onCompose && <WelcomeSuggestions onSelect={onCompose} />}
        </WorkspaceWelcomeCard>
      </div>
    </div>
  );
}
