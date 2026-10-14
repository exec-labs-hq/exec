import React, { useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';
import {
  MemoryGlyph,
  OrchestrationGlyph,
  EyeOpenGlyph,
} from '../../../components/icons/index.js';
import type { MemoryTab } from '../model/routes.js';

export interface MemoryTabBarProps {
  activeTab: MemoryTab;
  onTabChange: (tab: MemoryTab) => void;
  pendingCount?: number;
}

interface TabItem {
  id: MemoryTab;
  label: string;
  icon: IconType;
}

const TABS: readonly TabItem[] = [
  { id: 'memories', label: 'Memory', icon: MemoryGlyph },
  { id: 'review', label: 'Preview', icon: EyeOpenGlyph },
  { id: 'trajectories', label: 'Trajectories', icon: OrchestrationGlyph },
];

export function MemoryTabBar({
  activeTab,
  onTabChange,
  pendingCount = 0,
}: MemoryTabBarProps): React.JSX.Element {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKeyDown = (e: React.KeyboardEvent, index: number) => {
    let nextIndex = -1;
    if (e.key === 'ArrowRight') {
      nextIndex = (index + 1) % TABS.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (index - 1 + TABS.length) % TABS.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = TABS.length - 1;
    }
    if (nextIndex >= 0) {
      e.preventDefault();
      const nextTab = TABS[nextIndex];
      if (nextTab) {
        onTabChange(nextTab.id);
        tabRefs.current[nextIndex]?.focus();
      }
    }
  };

  return (
    <div className="w-full border-b border-border">
      <div className="overflow-x-auto">
        <div role="tablist" aria-label="Memory views" className="flex w-max min-w-full items-center justify-start gap-6">
          {TABS.map((tab, idx) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                id={`memory-tab-${tab.id}`}
                aria-selected={isSelected}
                aria-controls="memory-tab-panel"
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onTabChange(tab.id)}
                onKeyDown={(e) => handleKeyDown(e, idx)}
                className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-1 pb-3 pt-1 text-sm font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring ${
                  isSelected
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground interactive-surface hover:border-border-strong hover:text-foreground'
                }`}
              >
                <Icon icon={tab.icon} size="xsm" color="inherit" />
                <span>{tab.label}</span>
                {tab.id === 'review' && pendingCount > 0 && (
                  <span
                    className="inline-flex min-w-4 items-center justify-center rounded-pill bg-warning/15 px-1 py-0.5 text-[10px] font-medium leading-none tabular-nums text-warning"
                    aria-label={`${pendingCount} pending review`}
                  >
                    {pendingCount > 99 ? '99+' : pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
