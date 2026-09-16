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
    <div role="listbox" aria-label="Choose coding agent" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-52 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1">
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
              onClick={() => {
                onHarnessChange(item.harnessId);
                onPickerChange(null);
              }}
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
              onClick={() => {
                onTerminalAgentChange?.(agent);
                onPickerChange(null);
              }}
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
          onClick={() => {
            onPickerChange(null);
            onOpenAgentSettings();
          }}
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
}: Pick<HarnessModelPickerProps, 'modelsLoadFailed' | 'modelsLoading' | 'onModelChange' | 'onPickerChange' | 'onRetryModels'> & {
  effectiveModelId: string | null;
  modelsForMenu: ReadonlyArray<{ id: string; displayName: string }>;
}): React.JSX.Element {
  return (
    <div role="listbox" aria-label="Choose model" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-52 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1">
      {modelsForMenu.map((model) => (
        <button
          key={model.id}
          type="button"
          role="option"
          aria-selected={model.id === effectiveModelId}
          onClick={() => {
            onModelChange(model.id);
            onPickerChange(null);
          }}
          className={'flex h-7 w-full items-center rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (model.id === effectiveModelId ? 'bg-muted text-foreground' : 'text-foreground')}
        >
          <span className="min-w-0 flex-1 truncate">{model.displayName}</span>
          {model.id === effectiveModelId && <span className="text-[11px] text-muted-foreground">Selected</span>}
        </button>
      ))}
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
