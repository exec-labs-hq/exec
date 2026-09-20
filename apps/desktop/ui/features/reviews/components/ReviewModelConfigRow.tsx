import { Icon } from '@astryxdesign/core/Icon';

import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { SettingsStatus } from '../../settings/primitives/public.js';
import type { ReviewAgentOption } from '../model/review-agent-options.js';

export interface ReviewModelConfigRowProps {
  agent: ReviewAgentOption;
  models: readonly HarnessModel[];
  loading: boolean;
  selectedModelId: string | null;
  disabled?: boolean;
  onSelectModel: (modelId: string | null) => void;
}

/** Settings-styled model configuration row for the selected review agent. */
export function ReviewModelConfigRow({
  agent,
  models,
  loading,
  selectedModelId,
  disabled = false,
  onSelectModel,
}: ReviewModelConfigRowProps): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
      <div className="px-3.5 py-3">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <p className="type-caption font-medium text-foreground">Model</p>
            <p className="mt-0.5 type-micro text-muted-foreground">
              {agent.kind === 'managed'
                ? 'Choose which model will evaluate your code.'
                : 'Configured natively inside your terminal environment.'}
            </p>
          </div>
          <div className="shrink-0">
            {agent.kind === 'managed' ? (
              loading && models.length === 0 ? (
                <div className="flex h-7 items-center gap-2 px-2 text-muted-foreground">
                  <LoadingIndicator size="sm" label="Loading models" labelClassName="type-caption" />
                </div>
              ) : models.length > 0 ? (
                <div className="relative flex h-7 min-w-44 items-center rounded-sm border border-border bg-card pr-1 focus-within:border-border-strong">
                  <select
                    aria-label="Model"
                    value={selectedModelId ?? ''}
                    onChange={(event) => onSelectModel(event.target.value || null)}
                    disabled={disabled}
                    className="h-7 w-full min-w-0 cursor-pointer appearance-none truncate bg-transparent px-2 pr-6 type-caption text-foreground outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {models.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.displayName}
                      </option>
                    ))}
                  </select>
                  <span aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground">
                    <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                  </span>
                </div>
              ) : (
                <SettingsStatus label="Default model" tone="neutral" />
              )
            ) : (
              <SettingsStatus label="CLI default" tone="neutral" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
