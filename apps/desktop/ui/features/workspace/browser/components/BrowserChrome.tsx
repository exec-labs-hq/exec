import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import {
  BackGlyph,
  BrowserGlyph,
  CodeGlyph,
  FeedbackGlyph,
  ForwardGlyph,
  LockGlyph,
  MoreGlyph,
  OpenRefGlyph,
  RefreshGlyph,
  TargetGlyph,
  XGlyph,
} from '../../../../components/icons/index.js';
import type { BrowserSurfaceState, ViewportPreset } from '../model/types.js';
import { useAddressSuggestions } from '../runtime/useAddressSuggestions.js';
import { AddressSuggestions } from './AddressSuggestions.js';
import type { BrowserProfilesController } from '../runtime/useBrowserProfiles.js';
import { BrowserOptionsMenu } from './BrowserOptionsMenu.js';
import { BrowserProfileBadge } from './BrowserProfileBadge.js';

interface BrowserChromeProps {
  state: BrowserSurfaceState;
  onNavigate: (url: string) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  inspectorActive: boolean;
  onToggleInspector: () => void;
  onOpenDevTools: () => void;
  onOpenWindow?: () => void;
  onOpenSettings: () => void;
  onNewProfile?: () => void;
  viewportPreset: ViewportPreset;
  onSelectViewportPreset: (preset: ViewportPreset) => void;
  isStandalone?: boolean;
  /** Shown at the end of the address field, e.g. the saved-password key. */
  addressAccessory?: React.ReactNode;
  /** The browser's profiles: the badge shows the one in use, the menu lists them. */
  profiles: BrowserProfilesController;
}

const TOOL_BUTTON_CLASS =
  'flex size-6 shrink-0 items-center justify-center rounded-sm text-icon-secondary '
  + 'transition-colors hover:bg-muted hover:text-foreground '
  + 'disabled:pointer-events-none disabled:opacity-35';

function isSecure(url: string): boolean {
  return url.startsWith('https://');
}

/**
 * Sleek, compact browser tab chrome with refined typography and micro-icons.
 */
export function BrowserChrome({
  state,
  onNavigate,
  onBack,
  onForward,
  onReload,
  inspectorActive,
  onToggleInspector,
  onOpenDevTools,
  onOpenWindow,
  onOpenSettings,
  onNewProfile,
  viewportPreset,
  onSelectViewportPreset,
  isStandalone = false,
  addressAccessory,
  profiles,
}: BrowserChromeProps): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(state.url);
  const [focused, setFocused] = useState(false);
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  // WebKit collapses a focus-time select() on the mouseup that follows, which
  // left the caret mid-address so a typed URL was appended to the old one.
  const keepSelectionOnMouseUp = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(state.url);
  }, [state.url, focused]);

  const suggestions = useAddressSuggestions(draft, focused && draft !== state.url);

  const go = (address: string): void => {
    suggestions.dismiss();
    onNavigate(address);
    inputRef.current?.blur();
  };

  const submit = (event: React.FormEvent): void => {
    event.preventDefault();
    go(suggestions.highlightedUrl ?? draft);
  };

  return (
    // z-10: backdrop-blur makes this bar its own stacking context, so the options
    // menu inside it can only rise above the page area if the bar itself does.
    <div className="relative z-10 flex h-8.5 shrink-0 items-center gap-1 border-b border-border/70 bg-card/50 px-2 backdrop-blur-xs">
      {/* Navigation Controls */}
      <Tooltip content="Back" hasHoverIndication={false}>
        <button type="button" className={TOOL_BUTTON_CLASS} disabled={!state.canGoBack} onClick={onBack} aria-label="Back">
          <Icon icon={BackGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
      <Tooltip content="Forward" hasHoverIndication={false}>
        <button type="button" className={TOOL_BUTTON_CLASS} disabled={!state.canGoForward} onClick={onForward} aria-label="Forward">
          <Icon icon={ForwardGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
      <Tooltip content={state.loading ? 'Stop loading' : 'Reload page'} hasHoverIndication={false}>
        <button
          type="button"
          className={TOOL_BUTTON_CLASS}
          onClick={onReload}
          aria-label={state.loading ? 'Stop' : 'Reload'}
        >
          <Icon icon={state.loading ? XGlyph : RefreshGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>

      {/* Address Bar */}
      <form onSubmit={submit} className="relative flex min-w-0 flex-1">
        <div className="flex h-6.5 min-w-0 flex-1 items-center gap-1.5 rounded-sm border border-border/60 bg-muted/40 px-2 transition-colors focus-within:border-primary/60 focus-within:bg-background">
          <span aria-hidden="true" className="shrink-0 text-icon-secondary">
            <Icon icon={isSecure(state.url) ? LockGlyph : BrowserGlyph} size="xsm" color="inherit" />
          </span>
          <input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={(event) => {
              setFocused(true);
              event.target.select();
              keepSelectionOnMouseUp.current = true;
            }}
            onMouseUp={(event) => {
              // Only the click that focused the field keeps the full selection;
              // later clicks place the caret as usual.
              if (keepSelectionOnMouseUp.current) event.preventDefault();
              keepSelectionOnMouseUp.current = false;
            }}
            onBlur={() => {
              keepSelectionOnMouseUp.current = false;
              setFocused(false);
              setDraft(state.url);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                suggestions.move(event.key === 'ArrowDown' ? 1 : -1);
              } else if (event.key === 'Escape') {
                setDraft(state.url);
                inputRef.current?.blur();
              }
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder="Search or enter address"
            aria-label="Address"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          {addressAccessory}
        </div>
        <AddressSuggestions items={suggestions.items} highlighted={suggestions.highlighted} onPick={go} />
      </form>

      {/* Action Tools */}
      <div className="flex items-center gap-0.5">
        {/* Grab Page Element */}
        <Tooltip content="Grab page element (inspect and copy to clipboard)" hasHoverIndication={false}>
          <button
            type="button"
            onClick={onToggleInspector}
            className={`flex size-6 shrink-0 items-center justify-center rounded-sm transition-colors ${
              inspectorActive
                ? 'border border-primary/50 bg-primary/20 text-primary'
                : 'text-icon-secondary hover:bg-muted hover:text-foreground'
            }`}
            aria-label="Grab page element"
            aria-pressed={inspectorActive}
          >
            <Icon icon={TargetGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>

        {/* Feedback / Comment */}
        <Tooltip content="Add page element feedback" hasHoverIndication={false}>
          <button
            type="button"
            onClick={onToggleInspector}
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-icon-secondary transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Add feedback"
          >
            <Icon icon={FeedbackGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>

        {/* Developer Tools (Native Detachable Console) */}
        <Tooltip content="Developer Tools (detachable console)" hasHoverIndication={false}>
          <button
            type="button"
            onClick={onOpenDevTools}
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-icon-secondary transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Open Developer Tools"
          >
            <Icon icon={CodeGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>

        {/* Open in Separate Exec Window / Detach */}
        {!isStandalone && onOpenWindow && (
          <Tooltip content="Move browser view to separate window" hasHoverIndication={false}>
            <button
              type="button"
              onClick={onOpenWindow}
              className="flex size-6 shrink-0 items-center justify-center rounded-sm text-icon-secondary transition-colors hover:bg-muted hover:text-foreground"
              aria-label="Move to separate window"
            >
              <Icon icon={OpenRefGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
        )}

        <BrowserProfileBadge
          profile={profiles.active}
          expanded={optionsMenuOpen}
          onClick={() => setOptionsMenuOpen((v) => !v)}
        />

        {/* Options Menu Button */}
        <Tooltip content="Browser options" hasHoverIndication={false}>
          <button
            type="button"
            onClick={() => setOptionsMenuOpen((v) => !v)}
            className={`flex size-6 shrink-0 items-center justify-center rounded-sm transition-colors ${
              optionsMenuOpen
                ? 'bg-muted text-foreground'
                : 'text-icon-secondary hover:bg-muted hover:text-foreground'
            }`}
            aria-label="Browser options menu"
            aria-haspopup="true"
            aria-expanded={optionsMenuOpen}
          >
            <Icon icon={MoreGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      </div>

      {/* Options Menu Popover */}
      <BrowserOptionsMenu
        isOpen={optionsMenuOpen}
        onClose={() => setOptionsMenuOpen(false)}
        onOpenSettings={onOpenSettings}
        onNewProfile={onNewProfile}
        profiles={profiles}
        viewportPreset={viewportPreset}
        onSelectViewportPreset={onSelectViewportPreset}
      />

      {/* Page Loading Bar */}
      {state.loading && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 animate-pulse bg-primary motion-reduce:animate-none"
        />
      )}
    </div>
  );
}
