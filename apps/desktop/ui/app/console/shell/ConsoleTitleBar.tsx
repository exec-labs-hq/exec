import type { MouseEventHandler } from 'react';

import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { useVoiceName } from '../../../features/voice/public.js';
import { NotificationBell } from '../../../features/notifications/public.js';
import { AgentActivityChip, KeepAwakeChip, ResourceChip } from '../../../features/resources/public.js';
import {
  BackGlyph,
  DarkModeGlyph,
  EndGlyph,
  ForwardGlyph,
  LightModeGlyph,
  PanelToggleGlyph,
  SettingsGlyph,
  SidebarToggleGlyph,
  UsageGlyph,
  VoiceModeGlyph,
} from '../../../components/icons/index.js';

export interface ConsoleTitleBarProps {
  isFullscreen: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  title: string | null;
  showFilesPanelToggle: boolean;
  filesPanelOpen: boolean;
  /** Names the right toggle for what it opens on this page. */
  filesPanelLabel?: string;
  onToggleFilesPanel: () => void;
  /** Agents mid-turn right now. */
  workingAgents: number;
  notificationsActive: boolean;
  onOpenNotifications: () => void;
  themeMode: 'light' | 'dark';
  onToggleTheme: () => void;
  usageActive: boolean;
  onOpenUsage: () => void;
  settingsActive: boolean;
  onToggleSettings: () => void;
  /** Starts a call with the chosen voice, or ends the live one. Omitted when voice input is off, which hides the action. */
  onToggleVoice?: () => void;
  voiceLive?: boolean;
  onMouseDown: MouseEventHandler<HTMLElement>;
  onDoubleClick: MouseEventHandler<HTMLElement>;
}

/** Console chrome only. Route, history, and all action state stay with the root. */
export function ConsoleTitleBar({
  isFullscreen,
  sidebarOpen,
  onToggleSidebar,
  canBack,
  canForward,
  onBack,
  onForward,
  title,
  showFilesPanelToggle,
  filesPanelOpen,
  filesPanelLabel = 'Toggle files panel',
  onToggleFilesPanel,
  workingAgents,
  notificationsActive,
  onOpenNotifications,
  themeMode,
  onToggleTheme,
  usageActive,
  onOpenUsage,
  settingsActive,
  onToggleSettings,
  onToggleVoice,
  voiceLive = false,
  onMouseDown,
  onDoubleClick,
}: ConsoleTitleBarProps): React.JSX.Element {
  const { labels: voiceText } = useVoiceName();
  return (
    /* First chrome row. On macOS the native traffic lights are overlaid on
       the webview and own their own hit area, so the left controls start
       clear of them instead of fighting for the same pixels. */
    <header
      className={
        'win-nav fixed inset-x-0 top-0 z-[80] flex h-9 items-center border-b border-border bg-sidebar/95 pr-2 backdrop-blur-xl select-none ' +
        (isFullscreen ? 'pl-2' : 'pl-[80px]')
      }
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
    >
      <div className="flex items-center gap-1">
        <Tooltip content="Back" hasHoverIndication={false}>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Back"
            disabled={!canBack}
            onClick={onBack}
          >
            <Icon icon={BackGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
        <Tooltip content="Forward" hasHoverIndication={false}>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Forward"
            disabled={!canForward}
            onClick={onForward}
          >
            <Icon icon={ForwardGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
        <span aria-hidden="true" className="h-4 w-px bg-border" />
        <Tooltip content={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'} hasHoverIndication={false}>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
            aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            onClick={onToggleSidebar}
          >
            <Icon icon={SidebarToggleGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      </div>

      {title && (
        <div className="pointer-events-none absolute left-1/2 z-10 max-w-[44vw] -translate-x-1/2 truncate text-center text-[12px] font-medium text-muted-foreground">
          {title}
        </div>
      )}

      <div className="ml-auto flex items-center gap-1">
        {showFilesPanelToggle && (
          <Tooltip content={filesPanelLabel} hasHoverIndication={false}>
            <button
              className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${filesPanelOpen ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
              aria-label={filesPanelLabel}
              aria-pressed={filesPanelOpen}
              onClick={onToggleFilesPanel}
            >
              <Icon icon={PanelToggleGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        )}
        <AgentActivityChip working={workingAgents} />
        <ResourceChip />
        <KeepAwakeChip workingAgents={workingAgents} />
        {onToggleVoice !== undefined && (
          <Tooltip content={voiceLive ? voiceText.end : voiceText.talk} hasHoverIndication={false}>
            <button
              type="button"
              className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface ${voiceLive ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-primary'}`}
              aria-label={voiceLive ? voiceText.end : voiceText.talk}
              aria-pressed={voiceLive}
              onClick={onToggleVoice}
            >
              <Icon icon={VoiceModeGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        )}
        <NotificationBell active={notificationsActive} onOpen={onOpenNotifications} />
        <Tooltip content={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} hasHoverIndication={false}>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
            aria-label={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={onToggleTheme}
          >
            <Icon icon={themeMode === 'dark' ? LightModeGlyph : DarkModeGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
        <Tooltip content="Usage" hasHoverIndication={false}>
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${usageActive ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
            aria-label="Usage"
            aria-pressed={usageActive}
            onClick={onOpenUsage}
          >
            <Icon icon={UsageGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
        {/* One control, two directions. Settings is a full-window page, so the
            chrome that opened it is also where it closes: a second bar inside
            the page could only repeat this button and the title beside it. */}
        <Tooltip content={settingsActive ? 'Close settings (Esc)' : 'Settings'} hasHoverIndication={false}>
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${settingsActive ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
            aria-label={settingsActive ? 'Close settings' : 'Settings'}
            aria-pressed={settingsActive}
            onClick={onToggleSettings}
          >
            <Icon icon={settingsActive ? EndGlyph : SettingsGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
