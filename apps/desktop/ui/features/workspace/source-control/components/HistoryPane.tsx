import { Icon } from '@astryxdesign/core/Icon';
import { Archive, Cloud, CornerDownLeft, Download, GitBranchPlus } from 'lucide-react';
import { useState } from 'react';
import { CheckGlyph, RepoGlyph } from '../../../../components/icons/index.js';
import type {
  GitWorkspaceAction,
  GitWorkspaceSnapshot,
} from '../../../../platform/tauri/git/source-control-types.js';
import { BranchComparison } from './BranchComparison.js';
import { BranchTools } from './BranchTools.js';
import { CommitHistory } from './CommitHistory.js';
import {
  CompactIconAction,
  DetailsSection,
  compactInputClass,
} from './SourceControlControls.js';
import { StashRow } from './StashRow.js';

type HistorySectionId = 'commits' | 'branches' | 'saved' | 'manage' | 'compare';

export function HistoryPane({
  snapshot,
  busy,
  run,
  rootPath,
}: {
  snapshot: GitWorkspaceSnapshot;
  rootPath: string;
  busy: boolean;
  run: (action: GitWorkspaceAction) => Promise<boolean>;
}): React.JSX.Element {
  const [branch, setBranch] = useState('');
  const [message, setMessage] = useState('');
  const [openSection, setOpenSection] = useState<HistorySectionId | null>('commits');
  const toggle = (id: HistorySectionId) =>
    setOpenSection((current) => (current === id ? null : id));

  return (
    <div className="border-b border-border">
      <CommitHistory
        key={`commits:${rootPath}:${snapshot.head}`}
        rootPath={rootPath}
        head={snapshot.head}
        open={openSection === 'commits'}
        onToggle={() => toggle('commits')}
      />

      <DetailsSection
        title="Branches"
        badge={snapshot.branches.length || undefined}
        open={openSection === 'branches'}
        onToggle={() => toggle('branches')}
      >
        <form
          className="mb-1.5 flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            void run({ kind: 'createBranch', branch: branch.trim() }).then((ok) => {
              if (ok) setBranch('');
            });
          }}
        >
          <input
            aria-label="New branch name"
            placeholder="New branch name..."
            value={branch}
            onChange={(event) => setBranch(event.target.value.slice(0, 240))}
            disabled={busy}
            className={compactInputClass}
          />
          <CompactIconAction
            type="submit"
            label="Create branch"
            icon={GitBranchPlus}
            bordered
            disabled={busy || !branch.trim()}
          />
        </form>
        {!snapshot.branches.length ? (
          <p className="px-1.5 py-1 text-xs text-muted-foreground">No branches yet.</p>
        ) : (
          <div className="-mx-1 flex flex-col">
            {snapshot.branches.map((item) => (
              <div
                key={`${item.remote}:${item.name}`}
                className={`group/branch flex h-6 items-center gap-1.5 rounded-compact-control px-1.5 text-xs ${
                  item.current
                    ? 'bg-accent/60 text-foreground'
                    : 'text-foreground/90 interactive-surface'
                }`}
              >
                <Icon
                  icon={item.current ? CheckGlyph : item.remote ? Cloud : RepoGlyph}
                  size="xsm"
                  color={item.current ? 'primary' : 'secondary'}
                />
                <span
                  className="min-w-0 flex-1 truncate"
                  title={item.remote ? `${item.name} (Remote branch)` : item.name}
                >
                  {item.name}
                </span>
                {item.current ? (
                  <span className="shrink-0 type-micro font-medium text-primary">Current</span>
                ) : (
                  <div className="opacity-0 transition-opacity duration-(--duration-fast) group-hover/branch:opacity-100 group-focus-within/branch:opacity-100">
                    <CompactIconAction
                      label={item.remote ? `Track ${item.name}` : `Switch to ${item.name}`}
                      icon={item.remote ? Download : CornerDownLeft}
                      disabled={busy || !!snapshot.operation}
                      onClick={() => void run({ kind: 'switchBranch', branch: item.name })}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </DetailsSection>

      <DetailsSection
        title="Saved work"
        badge={snapshot.stashes.length || undefined}
        open={openSection === 'saved'}
        onToggle={() => toggle('saved')}
      >
        <form
          className="mb-1.5 flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            void run({ kind: 'stashSave', message }).then((ok) => {
              if (ok) setMessage('');
            });
          }}
        >
          <input
            aria-label="Stash message"
            placeholder="Stash message..."
            value={message}
            onChange={(event) => setMessage(event.target.value.slice(0, 1000))}
            disabled={busy}
            className={compactInputClass}
          />
          <CompactIconAction
            type="submit"
            label="Save to stash"
            icon={Archive}
            bordered
            disabled={busy || !snapshot.files.length || !!snapshot.operation}
          />
        </form>
        {!snapshot.stashes.length ? (
          <p className="px-1 py-0.5 text-xs text-muted-foreground">No saved stashes.</p>
        ) : (
          <div className="-mx-1 flex flex-col gap-0.5">
            {snapshot.stashes.map((stash) => (
              <StashRow
                key={`${stash.reference}:${snapshot.revision}`}
                stash={stash}
                busy={busy}
                run={run}
              />
            ))}
          </div>
        )}
      </DetailsSection>

      <BranchTools
        snapshot={snapshot}
        busy={busy}
        run={run}
        open={openSection === 'manage'}
        onToggle={() => toggle('manage')}
      />
      <BranchComparison
        key={`compare:${rootPath}:${snapshot.head}`}
        rootPath={rootPath}
        open={openSection === 'compare'}
        onToggle={() => toggle('compare')}
      />
    </div>
  );
}
