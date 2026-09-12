/**
 * Memory page (Design PRD: Exec Console / Memory).
 *
 * Review and manage local memories without touching the voice turn path. The
 * page owns only Exec Console state; data arrives through `memory:*` events emitted by
 * Voice Input Host memory service after it talks to `execm`.
 *
 * Engine support: list, search, stats, create, edit, pin, delete/forget, and
 * provenance display.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { MetadataList } from '@astryxdesign/core/MetadataList';
import { MetadataListItem } from '@astryxdesign/core/MetadataList';
import { SegmentedControl } from '@astryxdesign/core/SegmentedControl';
import { SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import { MemoryListSkeleton } from '../shared/skeletons/index.js';
import { useCoreEvent } from '../shared/react/index.js';
import {
  memoryCreate,
  memoryDelete,
  memoryGetStats,
  memoryList,
  memoryPin,
  memorySearch,
  memoryUpdate,
  restartCoreService,
} from '../shared/ipc.js';
import type { MemoryApiStatus, MemoryHit, MemoryStatsPayload } from '../shared/events.js';
import {
  DatabaseGlyph,
  EditGlyph,
  ForgetGlyph,
  OpenRefGlyph,
  PinGlyph,
  SearchGlyph,
  ShieldGlyph,
} from '../shared/icons.js';

// --- types / constants -------------------------------------------------------

type FilterKey = 'all' | MemoryHit['kind'];

const FILTERS: ReadonlyArray<readonly [FilterKey, string]> = [
  ['all', 'All'],
  ['standing_context', 'Standing'],
  ['episode', 'Episodes'],
  ['fact', 'Facts'],
  ['trace', 'Trace'],
];

const EMPTY_STATS: MemoryStatsPayload['stats'] = {
  nodeCount: 0,
  edgeCount: 0,
  walBytes: 0,
  snapshotBytes: 0,
  codeIndexWorkspaces: 0,
  queryCacheEntries: 0,
  queryCacheHits: 0,
  queryCacheMisses: 0,
};

// --- helpers -----------------------------------------------------------------

function kindBadge(kind: MemoryHit['kind']): string {
  switch (kind) {
    case 'trace':
      return 'neutral';
    case 'fact':
      return 'blue';
    case 'episode':
      return 'green';
    case 'standing_context':
      return 'purple';
  }
}

function kindLabel(kind: MemoryHit['kind']): string {
  switch (kind) {
    case 'trace':
      return 'Trace';
    case 'fact':
      return 'Fact';
    case 'episode':
      return 'Episode';
    case 'standing_context':
      return 'Standing';
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function statusCopy(status: MemoryApiStatus): string {
  switch (status) {
    case 'ready':
      return 'Local memory ready';
    case 'disabled':
      return 'Local memory is off';
    case 'error':
      return 'Local memory unavailable';
  }
}

function compactScope(hit: MemoryHit): string {
  const scope = hit.scope;
  if (scope.kind === 'workspace') return 'workspace';
  if (scope.kind === 'session') return 'session';
  return 'user';
}

function sourceLabel(hit: MemoryHit): string {
  return hit.source.id ? `${hit.source.kind}:${hit.source.id}` : hit.source.kind;
}

// --- sub-components ----------------------------------------------------------

interface MemoryRowProps {
  hit: MemoryHit;
  selected: boolean;
  onSelect: () => void;
  onEdit: (hit: MemoryHit) => void;
  onPin: (hit: MemoryHit) => void;
  onDelete: (id: string) => void;
}

function MemoryRow({
  hit,
  selected,
  onSelect,
  onEdit,
  onPin,
  onDelete,
}: MemoryRowProps): React.JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const title = hit.summary || hit.text;
  const pinned = hit.tags.includes('pinned');

  const handleForget = (): void => {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    onDelete(hit.id);
    setConfirming(false);
  };

  return (
    <li>
      <Card className={selected ? 'border-accent/60 bg-accent/5' : ''}>
      <div className="flex items-start gap-3">
        <button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <Badge variant={kindBadge(hit.kind) as never} label={kindLabel(hit.kind)} />
            <span className="text-[11px] text-muted-foreground">{compactScope(hit)}</span>
            <span className="text-[11px] text-muted-foreground">source {hit.source.kind}</span>
          </div>
          <p className="line-clamp-2 text-sm leading-snug text-foreground">{title}</p>
          {hit.refs.length > 0 && (
            <p className="mt-1 text-[11px] text-muted-foreground">{hit.refs.length} refs available</p>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            label={pinned ? 'Unpin memory' : 'Pin memory'}
            icon={<Icon icon={PinGlyph} size="sm" />}
            variant="ghost"
            size="sm"
            onClick={() => onPin(hit)}
          />
          <IconButton
            label="Edit memory"
            icon={<Icon icon={EditGlyph} size="sm" />}
            variant="ghost"
            size="sm"
            onClick={() => onEdit(hit)}
          />
          <IconButton
            label="Forget memory"
            icon={<Icon icon={ForgetGlyph} size="sm" />}
            variant={confirming ? 'destructive' : 'ghost'}
            size="sm"
            onClick={handleForget}
          />
        </div>
      </div>
      {confirming && (
        <div className="mt-2 flex items-center justify-end gap-2 border-t border-border pt-2">
          <span className="text-xs text-muted-foreground">Forget this memory?</span>
          <Button
            label="Cancel"
            onClick={() => setConfirming(false)}
            size="sm"
            variant="ghost"
          />
          <Button
            label="Forget"
            onClick={handleForget}
            size="sm"
            variant="destructive"
          />
        </div>
      )}
      </Card>
    </li>
  );
}

interface DetailProps {
  hit: MemoryHit | null;
  editText: string;
  editing: boolean;
  onEditText: (value: string) => void;
  onStartEdit: (hit: MemoryHit) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onPin: (hit: MemoryHit) => void;
}

function MemoryDetail({
  hit,
  editText,
  editing,
  onEditText,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onPin,
}: DetailProps): React.JSX.Element {
  if (!hit) {
    return (
      <aside className="min-h-0">
        <EmptyState
          isCompact
          title="No memory selected"
          description="Select a memory to inspect source, scope, and refs."
        />
      </aside>
    );
  }
  const pinned = hit.tags.includes('pinned');

  return (
    <aside className="min-h-0 overflow-y-auto">
      <Card>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Memory</p>
          <h2 className="mt-1 text-base font-medium leading-snug text-foreground">{hit.summary || hit.text}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            label={pinned ? 'Unpin memory' : 'Pin memory'}
            icon={<Icon icon={PinGlyph} size="sm" />}
            variant="ghost"
            size="sm"
            onClick={() => onPin(hit)}
          />
          <IconButton
            label="Edit memory"
            icon={<Icon icon={EditGlyph} size="sm" />}
            variant="ghost"
            size="sm"
            onClick={() => onStartEdit(hit)}
          />
        </div>
      </div>

      <MetadataList columns="single">
        <MetadataListItem label="Kind">{kindLabel(hit.kind)}</MetadataListItem>
        <MetadataListItem label="Scope">{compactScope(hit)}</MetadataListItem>
        <MetadataListItem label="Source">{sourceLabel(hit)}</MetadataListItem>
        <MetadataListItem label="Score">{(hit.score ?? 1).toFixed(2)}</MetadataListItem>
      </MetadataList>

      <section className="mt-4">
        <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Summary
        </p>
        {editing ? (
          <div className="space-y-2">
            <textarea
              value={editText}
              onChange={(event) => onEditText(event.target.value)}
              className="min-h-[120px] w-full resize-y rounded-sm border border-border bg-card px-3 py-2 text-sm leading-relaxed text-foreground outline-none focus:border-accent"
            />
            <div className="flex justify-end gap-2">
              <Button label="Cancel" size="sm" variant="ghost" onClick={onCancelEdit} />
              <Button
                label="Save"
                size="sm"
                variant="primary"
                onClick={onSaveEdit}
                isDisabled={!editText.trim()}
              />
            </div>
          </div>
        ) : (
          <p className="text-sm leading-relaxed text-foreground">{hit.text}</p>
        )}
      </section>

      {(hit.entities.length > 0 || hit.tags.length > 0) && (
        <section className="mt-4 space-y-2">
          {hit.entities.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {hit.entities.map((entity) => (
                <Badge key={entity} label={entity} variant="neutral" />
              ))}
            </div>
          )}
          {hit.tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {hit.tags.map((tag) => (
                <Badge key={tag} label={`#${tag}`} variant="teal" />
              ))}
            </div>
          )}
        </section>
      )}

      <section className="mt-4">
        <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Trace refs
        </p>
        {hit.refs.length > 0 ? (
          <ul className="space-y-1">
            {hit.refs.map((ref) => (
              <li key={ref} className="flex items-center gap-2 rounded border border-border px-2 py-1.5">
                <Icon icon={OpenRefGlyph} size="sm" />
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">{ref}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No trace refs attached.</p>
        )}
      </section>

      {Object.keys(hit.provenance).length > 0 && (
        <section className="mt-4">
          <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Provenance
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px]">
            {Object.entries(hit.provenance).map(([key, value]) => (
              <Fragment key={key}>
                <dt className="font-mono text-muted-foreground">{key}</dt>
                <dd className="truncate text-foreground">{value}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}

      <p className="mt-4 select-all font-mono text-[10px] text-muted-foreground/70">{hit.id}</p>
      </Card>
    </aside>
  );
}

interface StatsCardProps {
  label: string;
  value: string;
}

function StatsCard({ label, value }: StatsCardProps): React.JSX.Element {
  return (
    <Card className="px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-mono text-sm text-foreground">{value}</p>
    </Card>
  );
}

// --- main page ---------------------------------------------------------------

export function MemoryPage(): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [hits, setHits] = useState<MemoryHit[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<MemoryApiStatus>('disabled');
  const [stats, setStats] = useState<MemoryStatsPayload['stats']>(EMPTY_STATS);
  const [showCreate, setShowCreate] = useState(false);
  const [createText, setCreateText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  const selected = hits.find((hit) => hit.id === selectedId) ?? null;
  const visibleHits = useMemo(
    () => hits.filter((hit) => filter === 'all' || hit.kind === filter),
    [filter, hits],
  );
  const standingCount = hits.filter((hit) => hit.kind === 'standing_context').length;
  const pinnedCount = hits.filter((hit) => hit.tags.includes('pinned')).length;

  useCoreEvent('memory:result', (payload) => {
    setHits(payload.hits);
    setStatus(payload.status ?? 'ready');
    setLoading(false);
    setSelectedId((current) => {
      if (current && payload.hits.some((hit) => hit.id === current)) return current;
      return payload.hits[0]?.id ?? null;
    });
  });

  useCoreEvent('memory:list', (payload) => {
    setHits(payload.nodes);
    setStatus(payload.status ?? 'ready');
    setLoading(false);
    setSelectedId((current) => {
      if (current && payload.nodes.some((hit) => hit.id === current)) return current;
      return payload.nodes[0]?.id ?? null;
    });
  });

  useCoreEvent('memory:item', (payload) => {
    setStatus(payload.status ?? 'ready');
    const node = payload.node;
    if (!node) return;
    setHits((current) => {
      const next = current.some((hit) => hit.id === node.id)
        ? current.map((hit) => (hit.id === node.id ? node : hit))
        : [node, ...current];
      return next;
    });
    setSelectedId(node.id);
  });

  useCoreEvent('memory:stats', (payload) => {
    setStats(payload.stats);
    setStatus(payload.status ?? 'ready');
  });

  useCoreEvent('memory:changed', (payload) => {
    setStatus(payload.status ?? 'ready');
    if (query.trim()) void doSearch(query);
    else void refreshList();
    void memoryGetStats();
  });

  const refreshList = useCallback(async () => {
    try {
      await memoryList(filter === 'all' ? undefined : { kinds: [filter] }, 20);
    } catch {
      setStatus('error');
    }
  }, [filter]);

  const doSearch = useCallback(
    async (q: string) => {
      const trimmed = q.trim();
      if (!trimmed || status === 'disabled') return;
      setLoading(true);
      try {
        await memorySearch(trimmed, filter === 'all' ? undefined : filter);
      } catch {
        setLoading(false);
        setStatus('error');
      }
    },
    [filter, status],
  );

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    void doSearch(query);
  };

  const handleDelete = async (id: string): Promise<void> => {
    await memoryDelete(id);
    setHits((current) => current.filter((hit) => hit.id !== id));
    setSelectedId((current) => (current === id ? null : current));
  };

  const handlePin = async (hit: MemoryHit): Promise<void> => {
    await memoryPin(hit.id, !hit.tags.includes('pinned'));
  };

  const startEdit = (hit: MemoryHit): void => {
    setSelectedId(hit.id);
    setEditingId(hit.id);
    setEditText(hit.text);
  };

  const cancelEdit = (): void => {
    setEditingId(null);
    setEditText('');
  };

  const saveEdit = async (): Promise<void> => {
    if (!editingId || !editText.trim()) return;
    await memoryUpdate(editingId, { text: editText.trim() });
    cancelEdit();
  };

  const handleCreate = async (): Promise<void> => {
    const text = createText.trim();
    if (!text || status === 'disabled') return;
    await memoryCreate({
      kind: 'fact',
      text,
      source: { kind: 'user' },
      scope: { kind: 'user', userId: 'local-user' },
      entities: [],
      tags: [],
      importance: 0.5,
      refs: [],
      provenance: { createdFrom: 'console' },
    });
    setCreateText('');
    setShowCreate(false);
  };

  useEffect(() => {
    void memoryGetStats();
    void refreshList();
  }, [refreshList]);

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_auto_1fr_auto] gap-4 p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-[28px] font-normal leading-[1.2]">Memory</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Review, search, and remove what Exec remembers locally.
          </p>
        </div>
        <Card className="flex items-center gap-2 px-3 py-2">
          <Icon icon={status === 'ready' ? ShieldGlyph : DatabaseGlyph} size="sm" />
          <div>
            <p className="text-xs text-foreground">{statusCopy(status)}</p>
            <p className="text-[11px] text-muted-foreground">Local only</p>
          </div>
        </Card>
        <Button
          label={showCreate ? 'Close' : 'Add Memory'}
          variant="secondary"
          onClick={() => setShowCreate((value) => !value)}
          isDisabled={status === 'disabled'}
        />
      </header>

      {showCreate && (
        <Card className="space-y-2">
          <TextInput
            label="New memory"
            value={createText}
            onChange={setCreateText}
            onEnter={() => void handleCreate()}
            placeholder="Add a fact for Exec to remember..."
            width="100%"
          />
          <div className="flex justify-end">
            <Button
              label="Create"
              variant="primary"
              onClick={() => void handleCreate()}
              isDisabled={!createText.trim()}
            />
          </div>
        </Card>
      )}

      {status === 'error' && (
        <Banner
          status="error"
          title="Memory is unavailable"
          description="Exec couldn’t load saved context. Try again."
          container="section"
          endContent={<Button label="Try again" size="sm" variant="secondary" clickAction={restartCoreService} />}
        />
      )}

      <section className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <StatsCard label="Standing context" value={`${standingCount}`} />
        <StatsCard label="Pinned" value={`${pinnedCount}`} />
        <StatsCard label="Nodes" value={`${stats.nodeCount}`} />
        <StatsCard label="WAL" value={formatBytes(stats.walBytes)} />
      </section>

      <section className="grid min-h-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-h-0 flex-col gap-3">
          <form onSubmit={handleSubmit} className="flex items-end gap-2">
            <TextInput
              label="Search local memory"
              isLabelHidden
              value={query}
              onChange={(value) => setQuery(value)}
              onEnter={() => void doSearch(query)}
              placeholder="Search local memory..."
              isDisabled={status === 'disabled'}
              disabledMessage="Local memory is off"
              startIcon={SearchGlyph}
              hasClear
              width="100%"
            />
            <Button
              label="Search"
              type="submit"
              variant="primary"
              isLoading={loading}
              isDisabled={loading || !query.trim() || status === 'disabled'}
            />
          </form>

          <SegmentedControl
            value={filter}
            onChange={(value) => setFilter(value as FilterKey)}
            label="Memory filter"
            size="sm"
          >
            {FILTERS.map(([key, label]) => (
              <SegmentedControlItem key={key} value={key} label={label} />
            ))}
          </SegmentedControl>

          {status === 'disabled' ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <EmptyState
                title="Local memory is off."
                description="Memory APIs now stay separate from agent prompts, so this page can load without opening the pill."
                isCompact
                actions={
                  <Button
                    label="Open Settings"
                    variant="secondary"
                    size="sm"
                    isDisabled
                    tooltip="Memory settings controls are not wired yet"
                  />
                }
              />
            </div>
          ) : loading && visibleHits.length === 0 ? (
            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
              <MemoryListSkeleton count={4} />
            </div>
          ) : visibleHits.length > 0 ? (
            <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
              {visibleHits.map((hit) => (
                <MemoryRow
                  key={hit.id}
                  hit={hit}
                  selected={hit.id === selectedId}
                  onSelect={() => setSelectedId(hit.id)}
                  onEdit={startEdit}
                  onPin={(h) => void handlePin(h)}
                  onDelete={(id) => void handleDelete(id)}
                />
              ))}
            </ul>
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <EmptyState
                isCompact
                title="Nothing remembered yet."
                description={
                  query.trim()
                    ? 'No matching local memories.'
                    : 'Exec stores useful context locally after turns, tools, imports, and approved meeting notes.'
                }
              />
            </div>
          )}
        </div>

        <MemoryDetail
          hit={selected}
          editing={editingId === selected?.id}
          editText={editText}
          onEditText={setEditText}
          onStartEdit={startEdit}
          onCancelEdit={cancelEdit}
          onSaveEdit={() => void saveEdit()}
          onPin={(hit) => void handlePin(hit)}
        />
      </section>

      <footer className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 font-mono text-[11px] text-muted-foreground">
        <span>{stats.edgeCount} edges</span>
        <span>snapshot {formatBytes(stats.snapshotBytes)}</span>
        <span>{stats.codeIndexWorkspaces} code indexes</span>
        <span>cache {stats.queryCacheHits}h / {stats.queryCacheMisses}m</span>
      </footer>
    </div>
  );
}
