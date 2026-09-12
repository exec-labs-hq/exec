/**
 * Settings: a page of its own, with one rail of sections and one detail pane.
 *
 * The sections do not fit a horizontal tab strip at a normal window width, so
 * they lived in a scroller that hid half of them. A vertical rail shows every
 * section at once and leaves the pane free to be a dense column of rows.
 *
 * Settings is also not part of a workspace. Rendering it inside the editor
 * column left the repository rail, tab bar, and file panel framing a surface
 * they have nothing to do with, and squeezed the pane into the leftover width.
 * It now takes the window, and the workspace behind it stays mounted so it
 * returns exactly as it was.
 *
 * The page deliberately has no bar of its own. The window chrome above it
 * already names the surface and carries the control that closes it, so a second
 * bar could only hold a duplicate label, and holding nothing at all left 36px of
 * empty space above the content. `onClose` here binds the keyboard path only.
 *
 * The route helpers below are the public contract with `main.tsx` and are
 * deliberately unchanged: chrome must not be able to break navigation.
 */
import { useEffect, useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';

import { AgentSettingsPage } from './AgentSettingsPage.js';
import { PrivacyDataSettingsPage } from './PrivacyDataSettingsPage.js';
import { GeneralSettingsPage } from './settings/GeneralSettingsPage.js';
import { PermissionsSettingsPage } from './settings/PermissionsSettingsPage.js';
import { SettingsEmpty, SettingsGroup, SettingsHeader } from './settings/SettingsPrimitives.js';
import { WorkspaceSettingsPage } from './settings/WorkspaceSettingsPage.js';
import { UsageSettingsPage } from './settings/UsageSettingsPage.js';
import { NotificationsPage } from './notifications/NotificationsPage.js';
import { useNotifications } from './notifications/useNotifications.js';
import { badgeLabel, type NotificationView } from '../shared/notification-types.js';
import {
  CodeGlyph,
  LockGlyph,
  NotificationGlyph,
  RepoGlyph,
  SettingsGlyph,
  ShieldGlyph,
  TeamGlyph,
  ToolGlyph,
  UsageGlyph,
  VoiceModeGlyph,
} from '../shared/icons.js';
import type { PermsChangedPayload } from '../shared/events.js';
import type { UsageMetric, UsageOverview, UsagePeriod } from './usage/usage-model.js';

/**
 * Models are intentionally absent: a model belongs to the coding agent that
 * provides it and is chosen per conversation, so a settings section could only
 * ever restate what the Agents section and the composer already own.
 */
export type SettingsTab =
  | 'general'
  | 'workspace'
  | 'notifications'
  | 'agents'
  | 'usage'
  | 'voice'
  | 'permissions'
  | 'privacy'
  | 'environment'
  | 'git';

const TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: IconType }> = [
  { id: 'general', label: 'General', icon: SettingsGlyph },
  { id: 'workspace', label: 'Team', icon: TeamGlyph },
  { id: 'notifications', label: 'Notifications', icon: NotificationGlyph },
  { id: 'agents', label: 'Agents', icon: CodeGlyph },
  { id: 'usage', label: 'Usage', icon: UsageGlyph },
  { id: 'voice', label: 'Voice & Audio', icon: VoiceModeGlyph },
  { id: 'permissions', label: 'Permissions', icon: ShieldGlyph },
  { id: 'privacy', label: 'Privacy & Data', icon: LockGlyph },
  { id: 'environment', label: 'Environment', icon: ToolGlyph },
  { id: 'git', label: 'Git', icon: RepoGlyph },
];

export function settingsTabForRoute(route: string): SettingsTab {
  if (route.startsWith('settings:')) {
    const tab = route.slice('settings:'.length);
    return TABS.some((candidate) => candidate.id === tab) ? tab as SettingsTab : 'general';
  }

  switch (route) {
    case 'workspace': return 'workspace';
    case 'notifications': return 'notifications';
    case 'voice': return 'voice';
    case 'perms': return 'permissions';
    case 'skills': return 'agents';
    case 'settings': return 'general';
    default: return 'general';
  }
}

export function routeForSettingsTab(tab: SettingsTab): string {
  switch (tab) {
    case 'voice': return 'voice';
    case 'permissions': return 'perms';
    case 'privacy': return 'settings:privacy';
    case 'workspace': return 'settings:workspace';
    case 'notifications': return 'settings:notifications';
    case 'general': return 'settings';
    default: return `settings:${tab}`;
  }
}

/**
 * A section that has no controls yet.
 *
 * It states what the section will govern rather than pretending to be empty,
 * which is the honest version of a placeholder.
 */
function PlaceholderSettingsTab({
  title,
  description,
  icon,
}: {
  title: string;
  description: string;
  icon: IconType;
}): React.JSX.Element {
  return (
    <>
      <SettingsHeader id="settings-section-heading" title={title} description={description} icon={icon} />
      <SettingsGroup>
        <SettingsEmpty
          title="Nothing to configure here yet."
          description="These controls arrive in a later update. Nothing is hidden from you in the meantime."
        />
      </SettingsGroup>
    </>
  );
}

function sectionContent(
  activeTab: SettingsTab,
  perms: PermsChangedPayload | null,
  usage: {
    period: UsagePeriod;
    onPeriodChange: (period: UsagePeriod) => void;
    metric: UsageMetric;
    onMetricChange: (metric: UsageMetric) => void;
    overview: UsageOverview;
    onProjectSelect: (projectId: string) => void;
    loading?: boolean;
    error?: string | null;
    hasData?: boolean;
    onRetry?: () => void;
  },
  onOpenNotification?: (view: NotificationView) => void,
): React.JSX.Element {
  switch (activeTab) {
    case 'agents':
      return <AgentSettingsPage />;
    case 'usage':
      return <UsageSettingsPage {...usage} />;
    case 'permissions':
      return <PermissionsSettingsPage perms={perms} />;
    case 'privacy':
      return <PrivacyDataSettingsPage />;
    case 'notifications':
      return <NotificationsPage onOpen={onOpenNotification ?? (() => {})} embedded />;
    case 'voice':
      return (
        <PlaceholderSettingsTab
          icon={VoiceModeGlyph}
          title="Voice & Audio"
          description="Voice controls are available here. Voice sends only your task to the selected coding conversation."
        />
      );
    case 'environment':
      return (
        <PlaceholderSettingsTab
          icon={ToolGlyph}
          title="Environment"
          description="Manage the local environment used by your workspaces."
        />
      );
    case 'git':
      return (
        <PlaceholderSettingsTab
          icon={RepoGlyph}
          title="Git"
          description="Review Project and workspace defaults."
        />
      );
    case 'workspace':
      return <WorkspaceSettingsPage />;
    case 'general':
      return <GeneralSettingsPage />;
  }
}

export function SettingsPage({
  activeTab,
  onTabChange,
  perms,
  usage,
  onClose,
  onNavigate,
  onOpenNotification,
}: {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  perms: PermsChangedPayload | null;
  usage: {
    period: UsagePeriod;
    onPeriodChange: (period: UsagePeriod) => void;
    metric: UsageMetric;
    onMetricChange: (metric: UsageMetric) => void;
    overview: UsageOverview;
    onProjectSelect: (projectId: string) => void;
    loading?: boolean;
    error?: string | null;
    hasData?: boolean;
    onRetry?: () => void;
  };
  /** Leave settings and return to the surface underneath. */
  onClose?: () => void;
  onNavigate?: (route: string) => void;
  onOpenNotification?: (view: NotificationView) => void;
}): React.JSX.Element {
  const { summary } = useNotifications();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    tabRefs.current = tabRefs.current.slice(0, TABS.length);
  }, []);

  // Escape is what a person tries first on a page that covers their work. It is
  // bound on the window, not the surface, so it works before anything is focused.
  useEffect(() => {
    if (!onClose) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A dialog on top of this page owns Escape. Closing the page underneath a
      // confirmation would answer a question the user was still being asked.
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleOpenNotification = (view: NotificationView): void => {
    if (onOpenNotification) {
      onOpenNotification(view);
      return;
    }
    if (view.action) {
      onClose?.();
      onNavigate?.(view.action.route);
    }
  };

  const selected = Math.max(0, TABS.findIndex((tab) => tab.id === activeTab));

  const focusTab = (index: number): void => {
    const tab = TABS[index];
    if (!tab) return;
    onTabChange(tab.id);
    tabRefs.current[index]?.focus();
  };

  // The rail is vertical, so Up and Down are the primary keys. Left and Right
  // stay wired because they were the only keys this page used to accept.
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
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          // 248px, just inside the 264px app rail: wide enough that a long
          // label like "Voice & Audio" sits in open space rather than filling
          // the row edge to edge.
          // The extra top padding is not decoration: it lands the first rail row
          // on the same optical line as the section title in the pane, which is
          // the only alignment the eye checks when the page opens.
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
                  // 32px rows at 13px, matching the app rail on the left of the
                  // window: settings navigation should not read smaller than the
                  // navigation it sits beside.
                  'flex h-8 shrink-0 items-center gap-2 rounded-sm px-2 text-left text-[13px] '
                  + 'transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring '
                  + (active
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground')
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
        {/* The pane takes every pixel the rail does not. Its content is a centred
            measure rather than a left-aligned block: on a full-window page a
            left-aligned column leaves one wide empty margin, while a centred one
            keeps the same air on both sides at any window size. The cap exists
            because a settings row read edge to edge on a 27in display puts the
            label and its control a screen apart. */}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div
            id="settings-tabpanel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            className="mx-auto w-full max-w-[880px] px-8 pb-10 pt-5"
          >
            {sectionContent(activeTab, perms, usage, handleOpenNotification)}
          </div>
        </div>
      </div>
    </div>
  );
}
