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
    <div className="flex h-full min-h-0 overflow-y-auto bg-background surface-stage px-6 pt-10 sm:px-10" style={{ paddingBottom: surfaceBottomInset(bottomInset) }}>
      <h1 className="sr-only">Workspace</h1>
      <div className="mx-auto my-auto w-full">
        <WorkspaceWelcomeCard
          title="Your next idea starts here"
          description="Explore an idea, plan a change, or build something new."
          context={repositoryName || branch ? (
            <div className="flex min-w-0 max-w-full items-center justify-center gap-1.5">
              {repositoryName && <ContextToken kind="Repository" label={repositoryName} icon={RepositoriesGlyph} />}
              {branch && (
                <span className="inline-flex max-w-24 shrink-0">
                  <ContextToken kind="Branch" label={branch} icon={RepoGlyph} />
                </span>
              )}
            </div>
          ) : undefined}
        >
          {onCompose && <WelcomeSuggestions onSelect={onCompose} />}
        </WorkspaceWelcomeCard>
      </div>
    </div>
  );
}
