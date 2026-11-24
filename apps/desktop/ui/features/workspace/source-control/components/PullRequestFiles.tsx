import { useState } from 'react';
import type {
  PrCollection,
  PrPageInfo,
  PullRequest,
  PullRequestAction,
} from '../../../../platform/tauri/git/pull-request-types.js';
import { formatCheckState } from '../model/format.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import { LoadMore } from './PullRequestDiscussion.js';
import type { PrAccordionSection } from './PullRequestPane.js';
import { PullRequestPatch } from './PullRequestPatch.js';
import { ProviderLink, usePullRequestProvider } from './PullRequestProvider.js';
import { Action, fieldClass, RowList, Submit } from './SourceControlControls.js';

function dotClass(tone: string): string {
  switch (tone) {
    case 'success':
      return 'bg-success';
    case 'danger':
      return 'bg-danger';
    case 'active':
      return 'bg-primary';
    default:
      return 'bg-muted-foreground';
  }
}

export function PullRequestFiles({
  rootPath,
  pr,
  busy,
  activeSection,
  onToggleSection,
  run,
  loadMore,
  onOpenPath,
}: {
  rootPath: string;
  pr: PullRequest;
  busy: boolean;
  activeSection: PrAccordionSection | null;
  onToggleSection: (id: PrAccordionSection) => void;
  run: (action: PullRequestAction) => Promise<boolean>;
  loadMore: (collection: PrCollection, page: PrPageInfo, threadId?: string) => Promise<void>;
  onOpenPath?: (path: string, line?: number) => void;
}): React.JSX.Element {
  const { label, capabilities } = usePullRequestProvider();
  const [path, setPath] = useState('');
  const [body, setBody] = useState('');
  const [location, setLocation] = useState<{
    path: string;
    headOid: string;
    line: number;
    side: 'LEFT' | 'RIGHT';
  } | null>(null);
  const validLocation = location?.path === path && location.headOid === pr.headRefOid ? location : null;
  return (
    <>
      {capabilities.checks && (
        <PanelDisclosure
          title="Checks"
          open={activeSection === 'checks'}
          onToggle={() => onToggleSection('checks')}
          description={pr.checks.length ? `${pr.checks.length}` : 'None'}
        >
          {!pr.checks.length && <p className="px-1 py-0.5 text-xs text-muted-foreground">No checks reported.</p>}
          {pr.checks.length > 0 && <RowList>
            {pr.checks.map((check, index) => {
              const { label: checkLabel, tone } = formatCheckState(check.conclusion || check.status);
              return (
                <div
                  key={check.id ?? `${check.name}:${index}`}
                  className="flex h-7 items-center justify-between gap-2 px-2 text-xs"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dotClass(tone)}`} />
                    <span className="min-w-0 truncate text-foreground">
                      <ProviderLink
                        url={check.detailsUrl}
                        check
                        className="text-foreground no-underline transition-colors duration-(--duration-fast) hover:text-primary hover:underline"
                      >
                        {check.name}
                      </ProviderLink>
                    </span>
                  </span>
                  <span className="shrink-0 type-micro text-muted-foreground">{checkLabel}</span>
                </div>
              );
            })}
          </RowList>}
          <LoadMore page={pr.pageInfo.checks} busy={busy} onLoad={() => void loadMore('checks', pr.pageInfo.checks)} />
        </PanelDisclosure>
      )}
      {capabilities.files && (
        <PanelDisclosure
          title="Changed files"
          open={activeSection === 'files'}
          onToggle={() => onToggleSection('files')}
          description={`${pr.files.length}${pr.pageInfo.files.hasNextPage ? '+' : ''}`}
        >
          {!pr.files.length && <p className="px-1 py-0.5 text-xs text-muted-foreground">No changed files reported.</p>}
          {pr.files.length > 0 && <RowList>
            {pr.files.map((file) => {
              const isSelected = path === file.path;
              return (
                <div
                  key={file.path}
                  className={`flex h-7 items-center gap-2 px-2 text-xs interactive-surface ${isSelected ? 'bg-accent text-foreground' : ''}`}
                >
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    className="min-w-0 flex-1 cursor-pointer truncate text-left text-foreground/90 outline-none focus-visible:underline"
                    title={`${file.path} (+${file.additions} -${file.deletions})`}
                    onClick={() => {
                      setPath((current) => (current === file.path ? '' : file.path));
                      setLocation(null);
                      if (onOpenPath) onOpenPath(file.path);
                    }}
                  >
                    {file.path}
                  </button>
                  <span className="shrink-0 font-mono type-micro tabular-nums text-muted-foreground">
                    {file.additions > 0 && <span className="text-success">+{file.additions}</span>}
                    {file.additions > 0 && file.deletions > 0 && ' '}
                    {file.deletions > 0 && <span className="text-danger">-{file.deletions}</span>}
                  </span>
                </div>
              );
            })}
          </RowList>}
          <LoadMore page={pr.pageInfo.files} busy={busy} onLoad={() => void loadMore('files', pr.pageInfo.files)} />
          {path && (
            <div className="mt-2">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <p className="min-w-0 truncate font-mono type-micro text-muted-foreground" title={path}>
                  {path}
                </p>
                {onOpenPath && (
                  <Action onClick={() => onOpenPath(path, validLocation?.line)}>Open file</Action>
                )}
              </div>
              <PullRequestPatch
                key={`${rootPath}:${pr.number}:${path}:${pr.headRefOid}`}
                rootPath={rootPath}
                number={pr.number}
                path={path}
                headOid={pr.headRefOid}
                disabled={busy || !capabilities.inlineComment || pr.state !== 'OPEN'}
                onSelect={(next) => setLocation({ path, headOid: pr.headRefOid, ...next })}
              />
              {capabilities.threads && capabilities.inlineComment && pr.state === 'OPEN' && (
                <form
                  className="mt-2 flex flex-col gap-1.5 rounded-compact-control border border-border bg-card/70 p-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!validLocation) return;
                    void run({
                      kind: 'inlineComment',
                      number: pr.number,
                      path,
                      line: validLocation.line,
                      side: validLocation.side,
                      body,
                      commitOid: pr.headRefOid,
                    }).then((ok) => {
                      if (ok) setBody('');
                    });
                  }}
                >
                  <p className="type-micro text-muted-foreground">
                    {validLocation
                      ? `Commenting on ${validLocation.side === 'LEFT' ? 'old' : 'new'} line ${validLocation.line}.`
                      : `Select a line in the ${label} patch to add a code comment.`}
                  </p>
                  <textarea
                    aria-label="Line comment"
                    placeholder="Comment on selected line..."
                    className={fieldClass}
                    rows={2}
                    maxLength={60000}
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    disabled={busy}
                  />
                  <Submit label="Post line comment" disabled={busy || !validLocation || !body.trim()} />
                </form>
              )}
            </div>
          )}
        </PanelDisclosure>
      )}
    </>
  );
}
