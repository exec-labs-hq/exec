import { CheckGlyph } from '../../../../components/icons/index.js';
import { Icon } from '@astryxdesign/core/Icon';
import { PickerMenuSkeleton } from '../../../../components/skeletons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import type { HarnessModelPickerProps } from '../model/harness-model-picker.js';

type HarnessMenuProps = Pick<
  HarnessModelPickerProps,
  | 'harnessId'
  | 'inventory'
  | 'inventoryLoading'
  | 'onHarnessChange'
  | 'onOpenAgentSettings'
  | 'onPickerChange'
  | 'onTerminalAgentChange'
  | 'terminalAgent'
  | 'terminalAgents'
>;

export function HarnessPickerMenu({
  harnessId,
  inventory,
  inventoryLoading = false,
  onHarnessChange,
  onOpenAgentSettings,
  onPickerChange,
  onTerminalAgentChange,
  terminalAgent,
  terminalAgents = [],
}: HarnessMenuProps): React.JSX.Element {
  const showsSections = inventory.length > 0 && terminalAgents.length > 0;
  return (
    <div role="listbox" aria-label="Choose coding agent" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-56 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1.5 shadow-floating">
      {inventoryLoading && inventory.length === 0 && terminalAgents.length === 0 ? (
        <PickerMenuSkeleton count={3} />
      ) : (
        <>
          {showsSections && <SectionLabel>Chat</SectionLabel>}
          {inventory.map((item) => (
            <button
              key={item.harnessId}
              type="button"
              role="option"
              aria-selected={!terminalAgent && item.harnessId === harnessId}
              onClick={() => { onHarnessChange(item.harnessId); onPickerChange(null); }}
              className={'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (!terminalAgent && item.harnessId === harnessId ? 'bg-muted text-foreground' : 'text-foreground')}
            >
              <HarnessIcon harnessId={item.harnessId} label="" />
              <span className="min-w-0 flex-1 truncate">{item.displayName}</span>
              {!terminalAgent && item.harnessId === harnessId && <span className="text-[11px] text-muted-foreground">Selected</span>}
            </button>
          ))}
          {showsSections && <SectionLabel>Terminal</SectionLabel>}
          {terminalAgents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              role="option"
              aria-selected={agent.id === terminalAgent?.id}
              onClick={() => { onTerminalAgentChange?.(agent); onPickerChange(null); }}
              className={'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (agent.id === terminalAgent?.id ? 'bg-muted text-foreground' : 'text-foreground')}
            >
              <HarnessIcon harnessId={agent.icon} label="" />
              <span className="min-w-0 flex-1 truncate">{agent.name}</span>
              {agent.id === terminalAgent?.id && <span className="text-[11px] text-muted-foreground">Selected</span>}
            </button>
          ))}
        </>
      )}
      <div className="mt-1 border-t border-border px-1 pt-1">
        <button
          type="button"
          onClick={() => { onPickerChange(null); onOpenAgentSettings(); }}
          className="flex w-full rounded-sm px-2 py-1.5 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
        >
          Manage agents
        </button>
      </div>
    </div>
  );
}

export function ModelPickerMenu({
  effectiveModelId,
  modelsForMenu,
  modelsLoadFailed = false,
  modelsLoading,
  onModelChange,
  onPickerChange,
  onRetryModels,
  placement = 'top',
  onBack,
}: Pick<
  HarnessModelPickerProps,
  'modelsLoadFailed' | 'modelsLoading' | 'onModelChange' | 'onPickerChange' | 'onRetryModels'
> & {
  effectiveModelId: string | null;
  modelsForMenu: ReadonlyArray<{ id: string; displayName: string; isDefault?: boolean }>;
  placement?: 'top' | 'bottom';
  onBack?: () => void;
}): React.JSX.Element {
  const hasExplicitDefault = modelsForMenu.some((m) => m.isDefault);
  const positionClass = placement === 'bottom' ? 'top-[calc(100%+6px)] left-0' : 'bottom-[calc(100%+6px)] left-0';

  return (
    <div role="listbox" aria-label="Choose model" className={`absolute ${positionClass} z-40 max-h-72 w-64 overflow-y-auto rounded-card border border-border-strong bg-card p-1.5 shadow-floating select-none`}>
      {onBack && (
        <div className="flex items-center px-2 pt-1 pb-1.5 type-hint font-medium">
          <button type="button" onClick={onBack} className="flex items-center gap-1 rounded-sm text-primary hover:opacity-85">
            <span>‹</span><span>Effort</span>
          </button>
        </div>
      )}
      {modelsForMenu.map((model, idx) => {
        const isSelected = model.id === effectiveModelId;
        const isDefault = Boolean(model.isDefault || model.id === 'default' || (!hasExplicitDefault && idx === 0));
        return (
          <button
            key={model.id}
            type="button"
            role="option"
            aria-selected={isSelected}
            onClick={() => { onModelChange(model.id); onPickerChange(null); }}
            className={'group flex w-full items-center justify-between rounded-sm px-2 py-1.5 text-left type-caption transition-colors duration-(--duration-fast) ' + (isSelected ? 'bg-accent text-foreground' : 'text-foreground hover:bg-muted')}
          >
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium leading-snug">{isDefault ? 'Default' : model.displayName}</div>
              {isDefault && <div className="truncate type-hint normal-case tracking-normal text-muted-foreground leading-tight">Recommended set of models</div>}
            </div>
            {isSelected && <span className="shrink-0 pl-2 text-foreground"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>}
          </button>
        );
      })}
      {modelsLoading && modelsForMenu.length === 0 && <PickerMenuSkeleton count={3} />}
      {!modelsLoading && modelsForMenu.length === 0 && onRetryModels && (
        <button type="button" onClick={onRetryModels} className="flex h-8 w-full items-center rounded-sm px-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-muted">
          Retry models
        </button>
      )}
      {modelsLoadFailed && modelsForMenu.length > 0 && onRetryModels && (
        <div className="mt-1 border-t border-border px-1 pt-1">
          <button type="button" onClick={onRetryModels} className="flex w-full rounded-sm px-2 py-1.5 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground">
            Retry models
          </button>
        </div>
      )}
    </div>
  );
}

function SectionLabel({ children }: { children: string }): React.JSX.Element {
  return <p className="px-2 pb-0.5 pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">{children}</p>;
}
