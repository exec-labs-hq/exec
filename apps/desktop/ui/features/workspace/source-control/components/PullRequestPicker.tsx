import { useState, type RefObject } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Popover } from '@astryxdesign/core/Popover';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import {
  CheckGlyph,
  ChevronDownGlyph,
  CreatePullRequestGlyph,
  RepoGlyph,
  SearchGlyph,
} from '../../../../components/icons/index.js';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { usePullRequestCatalog } from '../runtime/usePullRequestCatalog.js';
import { Action } from './SourceControlControls.js';

export function PullRequestPicker({
  rootPath,
  repositoryKey,
  selected,
  currentNumber,
  triggerRef,
  disabled,
  onSelect,
}: {
  rootPath: string;
  repositoryKey: string | null;
  selected?: number;
  currentNumber?: number;
  triggerRef: RefObject<HTMLButtonElement | null>;
  disabled: boolean;
  onSelect: (number: number | undefined) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const state = usePullRequestCatalog(rootPath, repositoryKey, open);
  const search = query.trim().toLowerCase();
  const manual = Number(search.replace(/^#/, ''));
  const validNumber = /^#?\d+$/.test(search) && Number.isSafeInteger(manual) && manual > 0;
  const rows = (state.page?.items ?? []).filter((item) =>
    `${item.number} ${item.title} ${item.headRefName}`.toLowerCase().includes(search.replace(/^#/, '')),
  );
  const choose = (number: number | undefined) => {
    setOpen(false);
    setQuery('');
    onSelect(number);
  };
  const content = (
    <div
      className="flex flex-col gap-1"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && validNumber && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          choose(manual);
        }
      }}
    >
      <div className="px-1 pb-1.5">
        <TextInput
          label="Search pull requests"
          isLabelHidden
          placeholder="Search pull requests or #number"
          value={query}
          onChange={setQuery}
          startIcon={SearchGlyph}
          size="md"
        />
      </div>
      <button type="button" className={ROW} onClick={() => choose(undefined)}>
        <Icon icon={RepoGlyph} size="xsm" color="secondary" />
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-medium text-foreground">Current branch</span>
          <span className="block type-micro text-muted-foreground">Use this branch's pull request</span>
        </span>
        {selected === undefined && <Icon icon={CheckGlyph} size="xsm" color="secondary" />}
      </button>
      <div className="my-1 h-px bg-border/70" role="separator" />
      <div className="flex items-center justify-between px-2 pb-0.5">
        <span className="type-micro font-medium text-muted-foreground">Open pull requests</span>
        {state.loading && (
          <span role="status" className="type-micro text-muted-foreground">
            Loading...
          </span>
        )}
      </div>
      <div className="quiet-scrollbar max-h-60 overflow-y-auto">
        {rows.map((item) => (
          <button key={item.number} type="button" className={ROW} onClick={() => choose(item.number)}>
            <span className="shrink-0 text-muted-foreground">
              <Icon icon={CreatePullRequestGlyph} size="xsm" color="inherit" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium text-foreground">{item.title}</span>
              <span className="mt-0.5 block truncate type-micro text-muted-foreground">
                #{item.number} · {item.headRefName}
                {item.isDraft ? ' · Draft' : ''}
              </span>
            </span>
            {selected === item.number && <Icon icon={CheckGlyph} size="xsm" color="secondary" />}
          </button>
        ))}
        {!state.loading && !rows.length && (
          <p className="px-2 py-2.5 text-xs text-muted-foreground">
            {!repositoryKey
              ? 'Enter a pull request number to open it.'
              : search
                ? 'No matching loaded pull requests.'
                : 'No open pull requests.'}
          </p>
        )}
      </div>
      {state.error && (
        <ErrorNotice
          title="Couldn't load pull requests"
          description={state.error}
          action={{ label: 'Try again', onClick: state.retry }}
        />
      )}
      {state.page?.pageInfo.hasNextPage && (
        <Action fullWidth disabled={state.loading} onClick={() => void state.loadMore()}>
          Load more pull requests
        </Action>
      )}
      {validNumber && (
        <div className="border-t border-border/70 pt-1">
          <button type="button" className={ROW} onClick={() => choose(manual)}>
            <Icon icon={SearchGlyph} size="xsm" color="secondary" />
            <span className="flex-1 text-xs text-foreground">Open pull request #{manual}</span>
            <span className="rounded-compact-control bg-muted px-1.5 py-0.5 type-micro text-muted-foreground">
              Enter ↵
            </span>
          </button>
        </div>
      )}
      <p className="px-2 pt-1 type-micro text-muted-foreground">
        Search loaded results, or enter any pull request number.
      </p>
    </div>
  );
  return (
    <Popover
      label="Choose pull request"
      content={content}
      width={300}
      placement="below"
      alignment="start"
      isOpen={open}
      onOpenChange={setOpen}
      isEnabled={!disabled}
    >
      {(props) => (
        <Tooltip content="Choose a pull request" hasHoverIndication={false}>
          <button
            {...props}
            ref={(node) => {
              props.ref(node);
              triggerRef.current = node;
            }}
            type="button"
            aria-label="Open another pull request"
            disabled={disabled}
            className="inline-flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-compact-control px-1.5 text-xs text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
          >
            <span className="shrink-0 text-muted-foreground">
              <Icon icon={CreatePullRequestGlyph} size="xsm" color="inherit" />
            </span>
            <span className="shrink-0 whitespace-nowrap font-medium">{currentNumber ? `#${currentNumber}` : 'Pull request'}</span>
            <span className="truncate text-muted-foreground">
              {selected === undefined ? 'Current branch' : 'Selected'}
            </span>
            <span className="shrink-0 text-muted-foreground">
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </button>
        </Tooltip>
      )}
    </Popover>
  );
}

const ROW =
  'flex w-full cursor-pointer items-center gap-2 rounded-compact-control px-2 py-1.5 text-left text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-1 focus-visible:ring-ring';
