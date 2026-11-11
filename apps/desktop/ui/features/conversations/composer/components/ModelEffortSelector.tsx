import { useEffect, useRef, useState } from 'react';
import type { HarnessModelEffort } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { EffortPanel } from './EffortPanel.js';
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
    <EffortPanel
      panelRef={containerRef}
      efforts={efforts}
      effort={effort}
      onEffortChange={onEffortChange}
      modelName={modelName}
      onOpenModels={onOpenModels}
      ariaLabel={ariaLabel}
      style={maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      className={`absolute ${positionClass} ${alignClass} z-50`}
    />
  );
}
