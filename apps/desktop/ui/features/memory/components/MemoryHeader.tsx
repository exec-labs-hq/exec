import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';

import { DatabaseGlyph, ShieldGlyph } from '../../../components/icons/index.js';
import type { MemoryRuntime } from '../hooks/useMemoryRuntime.js';
import { statusCopy } from '../model/presentation.js';

/** The Memory heading, status, and inline create surface. */
export function MemoryHeader({ runtime }: { runtime: MemoryRuntime }): React.JSX.Element {
  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-[28px] font-normal leading-[1.2]">Memory</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Review, search, and remove what Exec remembers locally.
          </p>
        </div>
        <Card className="flex items-center gap-2 px-3 py-2">
          <Icon icon={runtime.status === 'ready' ? ShieldGlyph : DatabaseGlyph} size="sm" />
          <div>
            <p className="text-xs text-foreground">{statusCopy(runtime.status)}</p>
            <p className="text-[11px] text-muted-foreground">Local only</p>
          </div>
        </Card>
        <Button
          label={runtime.showCreate ? 'Close' : 'Add Memory'}
          variant="secondary"
          onClick={() => runtime.setShowCreate((value) => !value)}
          isDisabled={runtime.status === 'disabled'}
        />
      </header>

      {runtime.showCreate && (
        <Card className="space-y-2">
          <TextInput
            label="New memory"
            value={runtime.createText}
            onChange={runtime.setCreateText}
            onEnter={() => void runtime.handleCreate()}
            placeholder="Add a fact for Exec to remember..."
            width="100%"
          />
          <div className="flex justify-end">
            <Button
              label="Create"
              variant="primary"
              onClick={() => void runtime.handleCreate()}
              isDisabled={!runtime.createText.trim()}
            />
          </div>
        </Card>
      )}
    </>
  );
}
