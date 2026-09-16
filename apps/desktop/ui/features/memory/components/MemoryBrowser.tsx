import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl } from '@astryxdesign/core/SegmentedControl';
import { SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';

import { MemoryListSkeleton } from '../../../components/skeletons/index.js';
import { SearchGlyph } from '../../../components/icons/index.js';
import type { MemoryRuntime } from '../hooks/useMemoryRuntime.js';
import { FILTERS, type FilterKey } from '../model/contracts.js';
import { MemoryDetail } from './MemoryDetail.js';
import { MemoryRow } from './MemoryRow.js';

/** Search, filtering, list state, and selected-memory detail composition. */
export function MemoryBrowser({ runtime }: { runtime: MemoryRuntime }): React.JSX.Element {
  return (
    <section className="grid min-h-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="flex min-h-0 flex-col gap-3">
        <form onSubmit={runtime.handleSubmit} className="flex items-end gap-2">
          <TextInput
            label="Search local memory"
            isLabelHidden
            value={runtime.query}
            onChange={runtime.setQuery}
            onEnter={() => void runtime.doSearch(runtime.query)}
            placeholder="Search local memory..."
            isDisabled={runtime.status === 'disabled'}
            disabledMessage="Local memory is off"
            startIcon={SearchGlyph}
            hasClear
            width="100%"
          />
          <Button
            label="Search"
            type="submit"
            variant="primary"
            isLoading={runtime.loading}
            isDisabled={runtime.loading || !runtime.query.trim() || runtime.status === 'disabled'}
          />
        </form>

        <SegmentedControl
          value={runtime.filter}
          onChange={(value) => runtime.setFilter(value as FilterKey)}
          label="Memory filter"
          size="sm"
        >
          {FILTERS.map(([key, label]) => (
            <SegmentedControlItem key={key} value={key} label={label} />
          ))}
        </SegmentedControl>

        {runtime.status === 'disabled' ? (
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
        ) : runtime.loading && runtime.visibleHits.length === 0 ? (
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <MemoryListSkeleton count={4} />
          </div>
        ) : runtime.visibleHits.length > 0 ? (
          <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
            {runtime.visibleHits.map((hit) => (
              <MemoryRow
                key={hit.id}
                hit={hit}
                selected={hit.id === runtime.selectedId}
                onSelect={() => runtime.setSelectedId(hit.id)}
                onEdit={runtime.startEdit}
                onPin={(selected) => void runtime.handlePin(selected)}
                onDelete={(id) => void runtime.handleDelete(id)}
              />
            ))}
          </ul>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <EmptyState
              isCompact
              title="Nothing remembered yet."
              description={
                runtime.query.trim()
                  ? 'No matching local memories.'
                  : 'Exec stores useful context locally after turns, tools, imports, and approved meeting notes.'
              }
            />
          </div>
        )}
      </div>

      <MemoryDetail
        hit={runtime.selected}
        editing={runtime.editingId === runtime.selected?.id}
        editText={runtime.editText}
        onEditText={runtime.setEditText}
        onStartEdit={runtime.startEdit}
        onCancelEdit={runtime.cancelEdit}
        onSaveEdit={() => void runtime.saveEdit()}
        onPin={(hit) => void runtime.handlePin(hit)}
      />
    </section>
  );
}
