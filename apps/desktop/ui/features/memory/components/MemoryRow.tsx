import { useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';

import { EditGlyph, ForgetGlyph, PinGlyph } from '../../../components/icons/index.js';
import type { MemoryHit } from '../model/contracts.js';
import { compactScope, kindBadge, kindLabel } from '../model/presentation.js';

interface MemoryRowProps {
  hit: MemoryHit;
  selected: boolean;
  onSelect: () => void;
  onEdit: (hit: MemoryHit) => void;
  onPin: (hit: MemoryHit) => void;
  onDelete: (id: string) => void;
}

/** A selectable memory row with an explicit second-step forget action. */
export function MemoryRow({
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
