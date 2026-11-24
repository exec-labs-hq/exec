import { useState, type CSSProperties, type Ref } from 'react';
import { MessageSquare, SquareTerminal } from 'lucide-react';

import { ModeToggle } from '../../../../components/ModeToggle.js';
import { CheckGlyph } from '../../../../components/icons/index.js';
import { Icon } from '@astryxdesign/core/Icon';
import { PickerMenuSkeleton } from '../../../../components/skeletons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessModelPickerProps } from '../model/harness-model-picker.js';
import { useFloatingPosition } from './useFloatingPosition.js';

type HarnessMenuProps = Pick<
  HarnessModelPickerProps,
  | 'harnessId'
  | 'inventoryLoading'
  | 'onHarnessChange'
  | 'onPickerChange'
  | 'onTerminalAgentChange'
  | 'terminalAgents'
> & {
  /** Only the name and id of an agent are drawn. */
  inventory: ReadonlyArray<Pick<HarnessInventoryItem, 'harnessId' | 'displayName'>>;
  /** Absent where there is no settings page to open (the call pill), which also drops the footer. */
  onOpenAgentSettings?: () => void;
  selectedTerminalId?: string | null;
};

type AgentMode = 'chat' | 'terminal';
const MODE_ITEMS = [
  { value: 'chat', label: 'Chat', glyph: MessageSquare },
  { value: 'terminal', label: 'Terminal', glyph: SquareTerminal },
] as const;
const MODE_HINTS: Record<AgentMode, string> = {
  chat: 'Managed chat session',
  terminal: 'Live CLI in a terminal tab',
};

/** Where a panel sits and how tall it may grow. The prompt box floats it; the call pill places it itself. */
interface PanelPlacement {
  panelRef?: Ref<HTMLDivElement>;
  style?: CSSProperties;
  className?: string;
}

export function HarnessPickerMenu({
  placement: preferredPlacement = 'top',
  ...props
}: HarnessMenuProps & { placement?: 'top' | 'bottom' }): React.JSX.Element {
  const { floatingRef, placement, alignRight, maxHeight } = useFloatingPosition({
    preferredPlacement,
    maxAllowedHeight: 280,
    menuWidth: 240,
  });
  const positionClass = placement === 'bottom' ? 'top-[calc(100%+6px)]' : 'bottom-[calc(100%+6px)]';
  const alignClass = alignRight ? 'right-0' : 'left-0';
  return (
    <HarnessPickerPanel
      {...props}
      panelRef={floatingRef}
      style={maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      className={`absolute ${positionClass} ${alignClass} z-40`}
    />
  );
}

/** The agent list itself. The prompt box and the call pill both draw it. */
export function HarnessPickerPanel({
  harnessId,
  inventory,
  inventoryLoading = false,
  onHarnessChange,
  onOpenAgentSettings,
  onPickerChange,
  onTerminalAgentChange,
  selectedTerminalId,
  terminalAgents = [],
  panelRef,
  style,
  className = '',
}: HarnessMenuProps & PanelPlacement): React.JSX.Element {
  // Both kinds on offer: one kind at a time, opening on the kind already chosen. Otherwise show what exists.
  const hasModes = inventory.length > 0 && terminalAgents.length > 0;
  const selectionId = selectedTerminalId ?? harnessId;
  const selectionMode: AgentMode = selectedTerminalId ? 'terminal' : 'chat';
  const [view, setView] = useState({ selectionId, mode: selectionMode });
  // A changed choice resets the view; a refreshed inventory must not interrupt browsing.
  const mode = view.selectionId === selectionId ? view.mode : selectionMode;
  if (view.selectionId !== selectionId) setView({ selectionId, mode: selectionMode });
  const showsChat = !hasModes || mode === 'chat';
  const showsTerminal = !hasModes || mode === 'terminal';
  return (
    <div
      ref={panelRef}
      style={style}
      className={`flex w-60 flex-col overflow-hidden rounded-card border border-border-strong bg-card shadow-floating ${className}`}
    >
      {hasModes && (
        // Outside the scrolling list, so a long list scrolls beneath the toggle instead of taking it along.
        <div className="shrink-0 px-2 pt-2">
          <ModeToggle<AgentMode> ariaLabel="Agent mode" value={mode} onChange={(mode) => setView({ selectionId, mode })} items={MODE_ITEMS} showLabels preserveFocus className="w-full" />
          <p className="px-2 pb-0.5 pt-1.5 type-caption text-muted-foreground">{MODE_HINTS[mode]}</p>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 [mask-image:linear-gradient(to_bottom,transparent,black_6px,black_calc(100%-6px),transparent)]">
        {!hasModes && terminalAgents.length > 0 && <SectionLabel>Terminal</SectionLabel>}
        {inventoryLoading && inventory.length === 0 && terminalAgents.length === 0 ? (
          <PickerMenuSkeleton count={3} />
        ) : (
          <div role="listbox" aria-label="Choose coding agent">
            {showsChat && inventory.map((item) => (
              <button
                key={item.harnessId}
                type="button"
                role="option"
                aria-selected={!selectedTerminalId && item.harnessId === harnessId}
                onClick={() => { onHarnessChange(item.harnessId); onPickerChange(null); }}
                className={'flex h-8 w-full items-center gap-2 rounded-compact-control px-2.5 text-left type-caption transition-colors duration-(--duration-fast) interactive-surface ' + (!selectedTerminalId && item.harnessId === harnessId ? 'bg-muted text-foreground' : 'text-foreground')}
              >
                <HarnessIcon harnessId={item.harnessId} label="" />
                <span className="min-w-0 flex-1 truncate">{item.displayName}</span>
                {!selectedTerminalId && item.harnessId === harnessId && <span className="text-[11px] text-muted-foreground">Selected</span>}
              </button>
            ))}
            {showsTerminal && terminalAgents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                role="option"
                aria-selected={agent.id === selectedTerminalId}
                onClick={() => { onTerminalAgentChange?.(agent); onPickerChange(null); }}
                className={'flex h-8 w-full items-center gap-2 rounded-compact-control px-2.5 text-left type-caption transition-colors duration-(--duration-fast) interactive-surface ' + (agent.id === selectedTerminalId ? 'bg-muted text-foreground' : 'text-foreground')}
              >
                <HarnessIcon harnessId={agent.icon} label="" />
                <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                {agent.id === selectedTerminalId && <span className="text-[11px] text-muted-foreground">Selected</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {onOpenAgentSettings && (
        <div className="shrink-0 border-t border-border p-1">
          <button
            type="button"
            onClick={() => { onPickerChange(null); onOpenAgentSettings(); }}
            className="flex h-7 w-full items-center rounded-sm px-2 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
          >
            Manage agents
          </button>
        </div>
      )}
    </div>
  );
}

type ModelMenuProps = Pick<
  HarnessModelPickerProps,
  'modelsLoadError' | 'modelsLoadFailed' | 'modelsLoading' | 'onModelChange' | 'onPickerChange' | 'onRetryModels'
> & {
  effectiveModelId: string | null;
  modelsForMenu: ReadonlyArray<{ id: string; displayName: string; isDefault?: boolean }>;
  onBack?: () => void;
};

export function ModelPickerMenu({
  placement: preferredPlacement = 'top',
  ...props
}: ModelMenuProps & { placement?: 'top' | 'bottom' }): React.JSX.Element {
  const { floatingRef, placement, alignRight, maxHeight } = useFloatingPosition({
    preferredPlacement,
    maxAllowedHeight: 340,
    menuWidth: 256,
  });
  const positionClass = placement === 'bottom' ? 'top-[calc(100%+6px)]' : 'bottom-[calc(100%+6px)]';
  const alignClass = alignRight ? 'right-0' : 'left-0';
  return (
    <ModelPickerPanel
      {...props}
      panelRef={floatingRef}
      style={maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      className={`absolute ${positionClass} ${alignClass} z-40`}
    />
  );
}

/** The model list itself. The prompt box and the call pill both draw it. */
export function ModelPickerPanel({
  effectiveModelId,
  modelsForMenu,
  modelsLoadError = null,
  modelsLoadFailed = false,
  modelsLoading,
  onModelChange,
  onPickerChange,
  onRetryModels,
  onBack,
  panelRef,
  style,
  className = '',
}: ModelMenuProps & PanelPlacement): React.JSX.Element {
  const hasExplicitDefault = modelsForMenu.some((m) => m.isDefault);
  return (
    <div
      ref={panelRef}
      role="listbox"
      aria-label="Choose model"
      style={style}
      className={`flex w-64 flex-col overflow-hidden rounded-card border border-border-strong bg-card shadow-floating select-none ${className}`}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 [mask-image:linear-gradient(to_bottom,transparent,black_6px,black_calc(100%-6px),transparent)]">
      {onBack && (
        <div className="flex items-center pb-1.5 type-hint font-medium">
          <button type="button" onClick={onBack} aria-label="Back to effort"
            className="flex h-6 items-center gap-1 rounded-sm px-2 text-primary transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted motion-reduce:transition-none">
            <span>‹</span><span>Effort</span>
          </button>
        </div>
      )}
      {modelsForMenu.map((model, idx) => {
        const isSelected = model.id === effectiveModelId;
        const isDefault = Boolean(model.isDefault || model.id === 'default' || (!hasExplicitDefault && idx === 0));
        const title = model.displayName || (isDefault ? 'Default' : model.id);
        return (
          <button
            key={model.id || `empty-model-${idx}`}
            type="button"
            role="option"
            aria-selected={isSelected}
            onClick={() => { onModelChange(model.id); onPickerChange(null); }}
            className={'group flex w-full items-center justify-between rounded-compact-control px-2.5 py-1.5 text-left type-caption transition-colors duration-(--duration-fast) ' + (isSelected ? 'bg-accent text-foreground' : 'text-foreground interactive-surface')}
          >
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium leading-snug">
                {title}
                {isDefault && model.id !== '' && model.id !== 'default' && (
                  <span className="ml-1.5 type-hint normal-case tracking-normal font-normal text-muted-foreground">(Default)</span>
                )}
              </div>
              {isDefault && (
                <div className="truncate type-hint normal-case tracking-normal text-muted-foreground leading-tight">
                  Recommended model
                </div>
              )}
            </div>
            {isSelected && <span className="shrink-0 pl-2 text-foreground"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>}
          </button>
        );
      })}
      {modelsLoading && modelsForMenu.length === 0 && <PickerMenuSkeleton count={3} />}
      {!modelsLoading && modelsForMenu.length === 0 && (
        <p className="px-2 py-1.5 type-hint normal-case tracking-normal text-muted-foreground">
          {modelsLoadError ?? (modelsLoadFailed ? 'Could not load models right now.' : 'Default model managed by this coding agent.')}
        </p>
      )}
      {!modelsLoading && modelsForMenu.length === 0 && onRetryModels && (
        <button type="button" onClick={onRetryModels} className="flex h-8 w-full items-center rounded-sm px-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface">
          Retry models
        </button>
      )}
      {modelsLoadFailed && modelsForMenu.length > 0 && onRetryModels && (
        <div className="mt-1 border-t border-border px-1 pt-1">
          <button type="button" onClick={onRetryModels} className="flex w-full rounded-sm px-2 py-1.5 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground">
            Retry models
          </button>
        </div>
      )}
      </div>
    </div>
  );
}


function SectionLabel({ children }: { children: string }): React.JSX.Element {
  return <p className="px-2 pb-0.5 pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">{children}</p>;
}
