import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../../../../components/icons/index.js';
import type { HarnessModelEffort } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { modelEffortLabel } from '../model/model-effort.js';
import { EffortMeter } from './EffortMeter.js';
import { useFloatingPosition } from './useFloatingPosition.js';

export interface ModelEffortSelectorProps {
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  onEffortChange: (effort: string) => void;
  modelName?: string;
  defaultEffort?: string | null;
  placement?: 'top' | 'bottom';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onOpenModels?: () => void;
  ariaLabel?: string;
}

export function computeStepPercent(index: number, count: number): number {
  if (count <= 1) return 0;
  return (index / (count - 1)) * 100;
}

export function ModelEffortSelector({
  efforts,
  effort,
  onEffortChange,
  modelName = 'Model',
  placement = 'top',
  open: controlledOpen,
  onOpenChange,
  onOpenModels,
  ariaLabel,
}: ModelEffortSelectorProps): React.JSX.Element | null {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = controlledOpen ?? uncontrolledOpen;
  const setOpen = onOpenChange ?? setUncontrolledOpen;

  const containerRef = useRef<HTMLDivElement | null>(null);

  if (efforts.length === 0) return null;

  const activeIndex = Math.max(0, efforts.findIndex((r) => r.id === effort));
  const currentRung = efforts[activeIndex] ?? efforts[0];
  const count = efforts.length;
  const label = currentRung ? modelEffortLabel(currentRung.id) : 'Effort';

  const isUltra = count > 1 && activeIndex === count - 1;

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const handlePointerDownOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (containerRef.current && !containerRef.current.contains(target)) {
        if (target instanceof Element && target.closest('[aria-haspopup]')) {
          return;
        }
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDownOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDownOutside);
    };
  }, [isOpen, setOpen]);

  const selectStepByIndex = (index: number) => {
    const clamped = Math.max(0, Math.min(count - 1, index));
    const target = efforts[clamped];
    if (target && target.id !== effort) {
      onEffortChange(target.id);
    }
  };

  const { placement: resolvedPlacement, alignRight, maxHeight } = useFloatingPosition({
    targetRef: containerRef,
    preferredPlacement: placement,
    offset: 8,
    maxAllowedHeight: 280,
    menuWidth: 248,
  });

  if (!isOpen) return null;

  const positionClass = resolvedPlacement === 'bottom'
    ? 'top-[calc(100%+8px)]'
    : 'bottom-[calc(100%+8px)]';
  const alignClass = alignRight ? 'right-0' : 'left-0';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label={ariaLabel ?? 'Reasoning effort'}
      style={maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      className={
        `absolute ${positionClass} ${alignClass} z-50 w-[248px] overflow-y-auto rounded-card border border-border-strong bg-card p-3 shadow-floating outline-none select-none`
      }
    >

      {/* Popover Header: Clicking switches to Model Selector */}
      <button
        type="button"
        onClick={onOpenModels}
        className="group flex w-full items-center justify-between rounded-sm px-1 py-1 text-left type-caption outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
        title="Choose model"
      >
        <div className="flex min-w-0 items-center gap-1.5 truncate">
          <span className="truncate font-semibold text-foreground">{modelName}</span>
          <span
            key={currentRung?.id ?? label}
            className={
              'effort-label-in truncate '
              + (isUltra ? 'font-medium text-primary' : 'text-muted-foreground')
            }
          >
            {label}
          </span>
        </div>
        <span className="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>

      {/* Ascending bar meter: raising the effort reads as a level rising. */}
      <div className="mt-2.5 px-1.5">
        <EffortMeter
          efforts={efforts}
          activeIndex={activeIndex}
          onSelect={selectStepByIndex}
          label={ariaLabel ?? `Reasoning effort for ${modelName}`}
        />
      </div>
    </div>
  );
}
