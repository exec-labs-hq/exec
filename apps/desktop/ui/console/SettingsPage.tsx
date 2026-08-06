import { useEffect, useRef } from 'react';

import { AgentSettingsPage } from './AgentSettingsPage.js';
import { PrivacyDataSettingsPage } from './PrivacyDataSettingsPage.js';
import { PermsPage } from './Pages.js';
import type { PermsChangedPayload } from '../shared/events.js';

export type SettingsTab = 'general' | 'agents' | 'models' | 'voice' | 'permissions' | 'privacy' | 'environment' | 'git';

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'agents', label: 'Agents' },
  { id: 'models', label: 'Models' },
  { id: 'voice', label: 'Voice & Audio' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'privacy', label: 'Privacy & Data' },
  { id: 'environment', label: 'Environment' },
  { id: 'git', label: 'Git' },
];

export function settingsTabForRoute(route: string): SettingsTab {
  if (route.startsWith('settings:')) {
    const tab = route.slice('settings:'.length);
    return TABS.some((candidate) => candidate.id === tab) ? tab as SettingsTab : 'general';
  }

  switch (route) {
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
    case 'general': return 'settings';
    default: return `settings:${tab}`;
  }
}

function PlaceholderSettingsTab({ title, description }: { title: string; description: string }): React.JSX.Element {
  return (
    <section aria-labelledby="settings-section-heading">
      <h1 id="settings-section-heading" className="type-display text-foreground">{title}</h1>
      <p className="mt-2 max-w-[620px] type-caption text-muted-foreground">{description}</p>
    </section>
  );
}

export function SettingsPage({
  activeTab,
  onTabChange,
  perms,
}: {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  perms: PermsChangedPayload | null;
}): React.JSX.Element {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    tabRefs.current = tabRefs.current.slice(0, TABS.length);
  }, []);

  const selected = TABS.findIndex((tab) => tab.id === activeTab);
  const moveFocus = (direction: 1 | -1): void => {
    const next = (selected + direction + TABS.length) % TABS.length;
    const tab = TABS[next];
    if (!tab) return;
    onTabChange(tab.id);
    tabRefs.current[next]?.focus();
  };

  const content = activeTab === 'agents' ? <AgentSettingsPage />
    : activeTab === 'models' ? <PlaceholderSettingsTab title="Models" description="Models stay attached to the coding agent that provides them. Choose one when you start a new coding conversation." />
        : activeTab === 'voice' ? <PlaceholderSettingsTab title="Voice & Audio" description="Voice controls are available here. Voice sends only your task to the selected coding conversation." />
          : activeTab === 'permissions' ? <PermsPage perms={perms} />
            : activeTab === 'privacy' ? <PrivacyDataSettingsPage />
              : activeTab === 'environment' ? <PlaceholderSettingsTab title="Environment" description="Manage the local environment used by your workspaces." />
                : activeTab === 'git' ? <PlaceholderSettingsTab title="Git" description="Review repository and worktree defaults." />
                  : <PlaceholderSettingsTab title="General" description="Manage the appearance and behavior of Exec." />;

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground">
      <div
        className="w-full shrink-0 overflow-x-auto border-b border-border"
        role="tablist"
        aria-label="Settings sections"
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            moveFocus(1);
          }
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            moveFocus(-1);
          }
        }}
      >
        <div className="flex min-w-max gap-1 pl-3">
          {TABS.map((tab, index) => {
            const active = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                ref={(node) => { tabRefs.current[index] = node; }}
                id={`settings-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => onTabChange(tab.id)}
                className={
                  'border-b-2 px-3 py-2.5 type-button transition-colors duration-(--duration-fast) ' +
                  (active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')
                }
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          role="tabpanel"
          aria-labelledby={`settings-tab-${activeTab}`}
          className="w-full px-5 py-6 sm:px-8"
        >
          <div className="w-full">
            {content}
          </div>
        </div>
      </div>
    </div>
  );
}
