import { Icon } from '@astryxdesign/core/Icon';

import type { HarnessModel, HarnessModelEffort } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { modelEffortLabel } from '../../../entities/harness/model/effort.js';
import { SettingsStatus } from '../../settings/primitives/public.js';


export interface AgentModelConfigRowProps {
  agent: {kind: string};
  description?: string;
  models: readonly HarnessModel[];
  loading: boolean;
  selectedModelId: string | null;
  /** The selected model's effort ladder; the Effort row shows only when it has one. */
  efforts: readonly HarnessModelEffort[];
  selectedEffort: string | null;
  disabled?: boolean;
  onSelectModel: (modelId: string | null) => void;
  onSelectEffort: (effort: string) => void;
}

/** Settings-styled model and effort rows for the one selected review agent. */
export function AgentModelConfigRow({
  agent,
  description,
  models,
  loading,
  selectedModelId,
  efforts,
  selectedEffort,
  disabled = false,
  onSelectModel,
  onSelectEffort,
}: AgentModelConfigRowProps): React.JSX.Element {
  const modelOptions = [
    {value: '', label: 'Agent default'},
    ...(selectedModelId && !models.some((model) => model.id === selectedModelId) ? [{value: selectedModelId, label: `${selectedModelId} (saved)`}] : []),
    ...models.map((model) => ({value: model.id, label: model.displayName})),
  ];
  const effortOptions = [
    {value: '', label: 'Agent default'},
    ...(selectedEffort && !efforts.some((effort) => effort.id === selectedEffort) ? [{value: selectedEffort, label: `${selectedEffort} (saved)`}] : []),
    ...efforts.map((effort) => ({value: effort.id, label: modelEffortLabel(effort.id)})),
  ];
  const managed = agent.kind === 'managed';
  return (
    <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
      <ConfigRow
        title="Model"
        description={description ?? (managed ? 'Choose the model for this agent.' : 'Configured natively inside your terminal environment.')}
      >
        {!managed ? (
          <SettingsStatus label="CLI default" tone="neutral" />
        ) : loading && models.length === 0 ? (
          <div className="flex h-7 items-center gap-2 px-2 text-muted-foreground">
            <LoadingIndicator size="sm" label="Loading models" labelClassName="type-caption" />
          </div>
        ) : (models.length > 0 || selectedModelId) ? (
          <ConfigSelect
            label="Model"
            value={selectedModelId ?? ''}
            disabled={disabled}
            options={modelOptions}
            onChange={(value) => onSelectModel(value || null)}
          />
        ) : (
          <SettingsStatus label="Default model" tone="neutral" />
        )}
      </ConfigRow>
      {managed && (efforts.length > 0 || selectedEffort) && (
        <ConfigRow title="Effort" description="How hard the model thinks before it answers.">
          <ConfigSelect
            label="Effort"
            value={selectedEffort ?? ''}
            disabled={disabled}
            options={effortOptions}
            onChange={onSelectEffort}
          />
        </ConfigRow>
      )}
    </div>
  );
}

function ConfigRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="px-3.5 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="type-caption font-medium text-foreground">{title}</p>
          <p className="mt-0.5 type-micro text-muted-foreground">{description}</p>
        </div>
        <div className="shrink-0">{children}</div>
      </div>
    </div>
  );
}

function ConfigSelect({
  label,
  value,
  disabled,
  options,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <div className="relative flex h-7 min-w-44 items-center rounded-sm border border-border bg-card pr-1 focus-within:border-border-strong">
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="h-7 w-full min-w-0 cursor-pointer appearance-none truncate bg-transparent px-2 pr-6 type-caption text-foreground outline-none disabled:cursor-not-allowed disabled:opacity-60"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      <span aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground">
        <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
      </span>
    </div>
  );
}
