import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { useEffect, useId, useRef } from 'react';

import {
  AgentSettingsGlyph,
  ArchiveGlyph,
  BrowserGlyph,
  ImageFileGlyph,
  LaptopGlyph,
  LockGlyph,
  MemoryGlyph,
  NotificationGlyph,
  OrchestrationGlyph,
  SettingsGlyph,
  ShieldGlyph,
  SkillsGlyph,
  ToolGlyph,
  UsageGlyph,
  VoiceModeGlyph,
} from '../../../components/icons/index.js';
import { RailButton } from '../../../components/layout/RailButton.js';
import { useAppUpdateBadge } from '../../../platform/tauri/updater.js';
import { badgeLabel, useNotifications } from '../../notifications/public.js';
import type { SettingsTab } from '../model/routes.js';

const TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: IconType }> = [
  { id: 'general', label: 'General', icon: SettingsGlyph },
  { id: 'agents', label: 'Agents', icon: AgentSettingsGlyph },
  { id: 'hosts', label: 'Hosts', icon: LaptopGlyph },
  { id: 'orchestration', label: 'Orchestration', icon: OrchestrationGlyph },
  { id: 'mcp', label: 'MCP connections', icon: ToolGlyph },
  { id: 'browser', label: 'Browser Control', icon: BrowserGlyph },
  { id: 'generation', label: 'Generation', icon: ImageFileGlyph },
  { id: 'notifications', label: 'Notifications', icon: NotificationGlyph },
  { id: 'skills', label: 'Skills', icon: SkillsGlyph },
  { id: 'memory', label: 'Memory', icon: MemoryGlyph },
  { id: 'usage', label: 'Usage', icon: UsageGlyph },
  { id: 'voice', label: 'Voice and dictation', icon: VoiceModeGlyph },
  { id: 'privacy', label: 'Privacy & Data', icon: LockGlyph },
  { id: 'archive', label: 'Archive', icon: ArchiveGlyph },
  { id: 'permissions', label: 'Permissions', icon: ShieldGlyph },
];

/** The settings sections, shown in the sidebar in place of the workspace navigation. */
export function SettingsNavigation({
  activeTab,
  onTabChange,
  collapsed = false,
}: {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  /** Icon-only rows for the collapsed rail. */
  collapsed?: boolean;
}): React.JSX.Element {
  const { summary } = useNotifications();
  const unread = badgeLabel(summary.unread);
  const unreadId = useId();
  const hasUpdate = useAppUpdateBadge();
  const updateId = useId();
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
    <>
      <div
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
        role="tablist"
        aria-orientation="vertical"
        aria-label="Settings sections"
        onKeyDown={onKeyDown}
      >
        {TABS.map((tab, index) => {
          const isGeneral = tab.id === 'general';
          const isNotifications = tab.id === 'notifications';
          const describedBy = isGeneral && hasUpdate
            ? updateId
            : isNotifications && summary.unread > 0
              ? unreadId
              : undefined;
          return (
            <RailButton
              key={tab.id}
              buttonRef={(node) => { tabRefs.current[index] = node; }}
              id={`settings-tab-${tab.id}`}
              role="tab"
              ariaControls="settings-tabpanel"
              ariaDescribedBy={describedBy}
              active={tab.id === activeTab}
              collapsed={collapsed}
              hasAttention={(isGeneral && hasUpdate) || (isNotifications && summary.unread > 0)}
              badge={isGeneral && hasUpdate ? (
                <span
                  aria-hidden="true"
                  className="ml-auto flex h-4 items-center justify-center rounded-pill bg-primary px-1.5 text-[10px] font-medium text-primary-foreground"
                >
                  Update
                </span>
              ) : isNotifications && unread ? (
                <span
                  aria-hidden="true"
                  className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-pill bg-primary px-1 text-[10px] font-medium tabular-nums text-primary-foreground"
                >
                  {unread}
                </span>
              ) : null}
              icon={<Icon icon={tab.icon} size="sm" color="inherit" />}
              label={tab.label}
              onClick={() => onTabChange(tab.id)}
            />
          );
        })}
      </div>
      <span id={unreadId} role="status" aria-live="polite" className="sr-only">
        {summary.unread > 0 ? `${summary.unread} unread` : ''}
      </span>
      <span id={updateId} role="status" aria-live="polite" className="sr-only">
        {hasUpdate ? 'Update available' : ''}
      </span>
    </>
  );
}
