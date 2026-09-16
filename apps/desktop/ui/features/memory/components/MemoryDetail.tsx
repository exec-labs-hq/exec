import { Fragment } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { MetadataList } from '@astryxdesign/core/MetadataList';
import { MetadataListItem } from '@astryxdesign/core/MetadataList';

import { EditGlyph, OpenRefGlyph, PinGlyph } from '../../../components/icons/index.js';
import type { MemoryHit } from '../model/contracts.js';
import { compactScope, kindLabel, sourceLabel } from '../model/presentation.js';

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

/** The selected memory's inspect, edit, pin, and provenance surface. */
export function MemoryDetail({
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
