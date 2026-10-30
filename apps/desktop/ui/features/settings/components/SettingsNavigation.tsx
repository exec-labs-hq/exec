import { useEffect, useRef } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

import { useNotifications } from '../../notifications/public.js';
import { badgeLabel } from '../../notifications/model/notification-types.js';
import {
  AgentSettingsGlyph,
  ArchiveGlyph,
  BrowserGlyph,
  ImageFileGlyph,
  LockGlyph,
  MemoryGlyph,
  NotificationGlyph,
  OrchestrationGlyph,
  SettingsGlyph,
  ShieldGlyph,
  ToolGlyph,
  UsageGlyph,
  VoiceModeGlyph,
} from '../../../components/icons/index.js';
import type { SettingsTab } from '../model/routes.js';

const TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: IconType }> = [
  { id: 'general', label: 'General', icon: SettingsGlyph },
  { id: 'agents', label: 'Agents', icon: AgentSettingsGlyph },
  { id: 'orchestration', label: 'Orchestration', icon: OrchestrationGlyph },
  { id: 'mcp', label: 'MCP connections', icon: ToolGlyph },
  { id: 'browser', label: 'Browser Control', icon: BrowserGlyph },
  { id: 'generation', label: 'Generation', icon: ImageFileGlyph },
  { id: 'notifications', label: 'Notifications', icon: NotificationGlyph },
  { id: 'skills', label: 'Skills', icon: ToolGlyph },
  { id: 'memory', label: 'Memory', icon: MemoryGlyph },
  { id: 'usage', label: 'Usage', icon: UsageGlyph },
  { id: 'voice', label: 'Voice & Audio', icon: VoiceModeGlyph },
  { id: 'archive', label: 'Archive', icon: ArchiveGlyph },
  { id: 'permissions', label: 'Permissions', icon: ShieldGlyph },
  { id: 'privacy', label: 'Privacy & Data', icon: LockGlyph },
];

/** The vertical rail for the full-window Settings overlay. */
export function SettingsNavigation({
  activeTab,
  onTabChange,
}: {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
}): React.JSX.Element {
  const { summary } = useNotifications();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    tabRefs.current = tabRefs.current.slice(0, TABS.length);
  }, []);

  const selected = Math.max(0, TABS.findIndex((tab) => tab.id === activeTab));
  const focusTab = (index: number): void => {
    const tab = TABS[index];
    if (!tab) return;
    onTabChange(tab.id);
    tabRefs.current[index]?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1
        : 0;
    if (step !== 0) {
      event.preventDefault();
      focusTab((selected + step + TABS.length) % TABS.length);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      focusTab(0);
    }
    if (event.key === 'End') {
      event.preventDefault();
      focusTab(TABS.length - 1);
    }
  };

  return (
    <div
      className="flex w-[248px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border px-2.5 pb-2 pt-3"
      role="tablist"
      aria-orientation="vertical"
      aria-label="Settings sections"
      onKeyDown={onKeyDown}
    >
      {TABS.map((tab, index) => {
        const active = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            ref={(node) => { tabRefs.current[index] = node; }}
            id={`settings-tab-${tab.id}`}
            aria-controls="settings-tabpanel"
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onTabChange(tab.id)}
            className={
              'flex h-8 shrink-0 items-center gap-2 rounded-sm px-2 text-left text-[13px] '
              + 'transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring '
              + (active
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground interactive-surface hover:text-foreground')
            }
          >
            <Icon icon={tab.icon} size="sm" color="inherit" />
            <span className="truncate">{tab.label}</span>
            {tab.id === 'notifications' && summary.unread > 0 && (
              <span
                aria-label={`${summary.unread} unread`}
                className="ml-auto flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium tabular-nums text-primary-foreground"
              >
                {badgeLabel(summary.unread)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
