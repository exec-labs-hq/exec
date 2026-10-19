import { Icon } from '@astryxdesign/core/Icon';
import { MemoryGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { SettingsButton } from '../../settings/public.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { backgroundMessage, backgroundTitle, canRetryBackground } from '../model/background-view.js';
import type { BackgroundItem } from '../model/processing.js';

export interface BackgroundRowProps {
  item: BackgroundItem;
  pendingId: string | null;
  onRetry: (jobId: string) => void;
}

/** Exec's own work, such as importing chats or updating search. It belongs to no one chat. */
export function BackgroundRow({ item, pendingId, onRetry }: BackgroundRowProps): React.JSX.Element {
  const title = backgroundTitle(item);
  const agent = item.harness_id ? formatMemoryAgentName(item.harness_id) : 'your coding agent';
  return (
    <div className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/50">
          {item.kind === 'index'
            ? <Icon icon={MemoryGlyph} size="sm" color="secondary" />
            : <HarnessIcon harnessId={item.harness_id || 'agent'} label={agent} size="sm" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate type-caption font-medium text-foreground">{title}</p>
          <p className="mt-1 break-words type-caption text-muted-foreground">{backgroundMessage(item)}</p>
        </div>
      </div>
      {canRetryBackground(item) && (
        <div className="flex shrink-0 items-center gap-2 pl-9 sm:pl-0">
          <SettingsButton
            label="Try again"
            ariaLabel={`Try again: ${title}`}
            busy={pendingId === item.id}
            disabled={pendingId !== null}
            onClick={() => onRetry(item.id)}
          />
        </div>
      )}
    </div>
  );
}
