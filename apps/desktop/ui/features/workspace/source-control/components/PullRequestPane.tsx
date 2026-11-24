import { useRef, useState, type RefObject } from 'react';
import { EmptyStateCard } from '../../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { CreatePullRequestGlyph, RefreshGlyph } from '../../../../components/icons/index.js';
import { resolvePullRequestHosting } from '../model/hosted-providers.js';
import { usePullRequest } from '../runtime/usePullRequest.js';
import { PullRequestCreate } from './PullRequestCreate.js';
import { PullRequestDiscussion } from './PullRequestDiscussion.js';
import { PullRequestExtras } from './PullRequestExtras.js';
import { PullRequestFiles } from './PullRequestFiles.js';
import { PullRequestLifecycle } from './PullRequestLifecycle.js';
import { PullRequestMetadata } from './PullRequestMetadata.js';
import { PullRequestPicker } from './PullRequestPicker.js';
import { ProviderLink, PullRequestProvider } from './PullRequestProvider.js';
import { CompactIconAction, Section } from './SourceControlControls.js';

export type PrAccordionSection =
  | 'checks'
  | 'files'
  | 'conversation'
  | 'threads'
  | 'reviews'
  | 'manage'
  | 'extras';

export function PullRequestPane({
  rootPath,
  base,
  onOpenPath,
  headOid,
  published = false,
  remoteAvailable = true,
}: {
  rootPath: string;
  base: string;
  headOid?: string | null;
  published?: boolean;
  remoteAvailable?: boolean;
  onOpenPath?: (path: string, line?: number) => void;
}): React.JSX.Element {
  const [selection, setSelection] = useState<number | undefined>();
  const pickerRef = useRef<HTMLButtonElement>(null);
  const select = (next: number | undefined) => {
    setSelection(next);
    window.requestAnimationFrame(() => pickerRef.current?.focus());
  };
  if (!remoteAvailable) {
    return (
      <div className="px-2.5 pt-2">
        <EmptyStateCard
          variant="compact"
          icon={CreatePullRequestGlyph}
          title="Keep working locally"
          description="You can stage changes and make commits without a remote. Connect a GitHub.com remote and publish this branch to collaborate on a pull request."
        />
      </div>
    );
  }
  return (
    <PullRequestResource
      key={`${rootPath}:${selection ?? 'current'}`}
      rootPath={rootPath}
      number={selection}
      pickerRef={pickerRef}
      onSelect={select}
      base={base}
      headOid={headOid ?? null}
      published={published}
      onOpenPath={onOpenPath}
    />
  );
}

function PullRequestResource({
  rootPath,
  number,
  base,
  onOpenPath,
  headOid,
  published,
  pickerRef,
  onSelect,
}: {
  rootPath: string;
  pickerRef: RefObject<HTMLButtonElement | null>;
  onSelect: (number: number | undefined) => void;
  number?: number;
  base: string;
  headOid: string | null;
  published: boolean;
  onOpenPath?: (path: string, line?: number) => void;
}): React.JSX.Element {
  const state = usePullRequest(rootPath, number);
  const pr = state.snapshot?.pullRequest;
  const hosting = resolvePullRequestHosting(state.snapshot);
  const capabilities = hosting.capabilities;
  const [extraBusy, setExtraBusy] = useState(false);
  const [selectedSection, setSelectedSection] = useState<PrAccordionSection | null | undefined>(undefined);
  const busy = state.busy || state.loading || state.blocked || extraBusy || !hosting.repositoryKey;

  const defaultSection: PrAccordionSection | null = !pr
    ? null
    : capabilities.files && pr.files.length > 0
      ? 'files'
      : capabilities.threads && (pr.threads.length > 0 || pr.pageInfo.threads.hasNextPage)
        ? 'threads'
        : capabilities.comments
          ? 'conversation'
          : capabilities.checks
            ? 'checks'
            : null;
  const activeSection = selectedSection === undefined ? defaultSection : selectedSection;
  const toggleSection = (id: PrAccordionSection) =>
    setSelectedSection(activeSection === id ? null : id);

  const refreshControl = (
    <CompactIconAction
      label={state.providerUnavailable ? 'Check hosting availability' : 'Refresh pull request'}
      icon={RefreshGlyph}
      disabled={state.busy || state.loading || extraBusy}
      onClick={() => void state.refresh()}
    />
  );
  if (state.providerUnavailable) {
    return (
      <div className="px-2.5 pt-2">
        <section
          className="rounded-compact-control border border-border bg-card p-2.5 shadow-inset-hairline"
          role="status"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-foreground">Hosted pull requests</h3>
            {refreshControl}
          </div>
          <p className="mt-1 text-xs leading-snug text-muted-foreground">{state.error}</p>
        </section>
      </div>
    );
  }
  return (
    <PullRequestProvider snapshot={state.snapshot}>
      <div className="flex h-8 items-center justify-between gap-1 border-b border-border px-2">
        <PullRequestPicker
          rootPath={rootPath}
          repositoryKey={hosting.repositoryKey}
          selected={number}
          currentNumber={pr?.number ?? number}
          triggerRef={pickerRef}
          disabled={state.busy || state.blocked || extraBusy}
          onSelect={onSelect}
        />
        {refreshControl}
      </div>
      {state.error && (
        <ErrorNotice title="Pull request action unavailable" description={state.error} onDismiss={state.dismissError} />
      )}
      {state.loading && !state.snapshot && (
        <p role="status" className="px-2.5 py-2.5 text-xs text-muted-foreground">
          Loading pull request...
        </p>
      )}
      {!state.loading && !state.snapshot && state.error && (
        <p className="px-2.5 py-2.5 text-xs text-muted-foreground">Unavailable</p>
      )}
      {state.snapshot && !pr && (
        <Section
          divided={false}
          title={number ? `Pull request #${number} was not found` : 'No pull request for this branch'}
        >
          {number ? (
            <p className="text-xs leading-snug text-muted-foreground">
              Check the pull request number, or choose Current branch to return to this branch.
            </p>
          ) : (
            <PullRequestCreate
              key={hosting.repositoryKey ?? 'unverified'}
              base={state.snapshot.defaultBranch ?? base}
              busy={busy}
              run={state.run}
              headOid={headOid}
              published={published}
            />
          )}
        </Section>
      )}
      {pr && (
        <div key={`${hosting.provider}:${hosting.webBase}:${pr.number}`} className="border-b border-border">
          <div className="px-2.5 py-2">
            <PullRequestMetadata pr={pr} />
          </div>

          {(capabilities.checks || capabilities.files) && (
            <PullRequestFiles
              rootPath={rootPath}
              pr={pr}
              busy={busy}
              activeSection={activeSection}
              onToggleSection={toggleSection}
              run={state.run}
              loadMore={state.loadMore}
              onOpenPath={onOpenPath}
            />
          )}
          {(capabilities.comments || capabilities.threads || capabilities.reviews) && (
            <PullRequestDiscussion
              pr={pr}
              busy={busy}
              activeSection={activeSection}
              onToggleSection={toggleSection}
              run={state.run}
              loadMore={state.loadMore}
              onOpenPath={onOpenPath}
            />
          )}
          {(capabilities.edit || capabilities.lifecycle || capabilities.merge) && (
            <PullRequestLifecycle
              pr={pr}
              busy={busy}
              open={activeSection === 'manage'}
              onToggle={() => toggleSection('manage')}
              run={state.run}
            />
          )}
          {capabilities.advanced && hosting.repositoryKey && (
            <PullRequestExtras
              rootPath={rootPath}
              pr={pr}
              disabled={busy}
              open={activeSection === 'extras'}
              onToggle={() => toggleSection('extras')}
              onChanged={state.refresh}
              onBusyChange={setExtraBusy}
              repositoryKey={hosting.repositoryKey}
            />
          )}
          {!capabilities.comments && !capabilities.threads && !capabilities.reviews && (
            <p className="border-t border-border px-2.5 py-2.5 text-xs leading-snug text-muted-foreground">
              Continue the review on {hosting.label}.{' '}
              <ProviderLink url={pr.url}>Open {hosting.requestName}</ProviderLink>
            </p>
          )}
        </div>
      )}
    </PullRequestProvider>
  );
}
