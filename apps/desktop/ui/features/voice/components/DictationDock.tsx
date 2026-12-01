import { useLayoutEffect, useRef } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { RefreshGlyph, SettingsGlyph, XGlyph } from '../../../components/icons/index.js';
import type { DictationAction, DictationPillName } from '../../../platform/tauri/dictation.js';
import { DICTATION_DETAIL, DICTATION_SPOKEN, DICTATION_WORDS } from '../model/dictation-copy.js';
import type { BarsState } from './VoiceBars.js';
import { VoiceStatusLine, VoiceStatusMark } from './VoiceStatusMark.js';

/** The voice call's mark, read for a take: live while heard or written, at rest once it is done. */
const BARS: Record<DictationPillName, BarsState> = {
  listening: 'listening',
  warning: 'listening',
  transcribing: 'working',
  inserted: 'resting',
  no_field: 'resting',
  failed: 'resting',
  failed_expired: 'resting',
  not_configured: 'resting',
};

const focusRing = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';
const round = `flex shrink-0 items-center justify-center rounded-pill bg-muted text-foreground transition-colors duration-(--duration-fast) hover:bg-border-strong motion-reduce:transition-none ${focusRing}`;

interface Control {
  action: DictationAction;
  label: string;
  icon: IconType;
  pillText?: string;
}

/** Only a take that can still change offers buttons; Escape does the same as Cancel. */
function controlsFor(pill: DictationPillName): readonly Control[] {
  if (pill === 'not_configured') {
    return [
      { action: 'open_settings', label: 'Open Settings to configure dictation', icon: SettingsGlyph, pillText: 'Set up' },
      { action: 'dismiss', label: 'Dismiss', icon: XGlyph },
    ];
  }
  if (pill === 'failed') return [{ action: 'retry', label: 'Try again', icon: RefreshGlyph }, { action: 'dismiss', label: 'Dismiss', icon: XGlyph }];
  if (pill === 'failed_expired') return [{ action: 'dismiss', label: 'Dismiss', icon: XGlyph }];
  if (pill === 'transcribing') return [{ action: 'dismiss', label: 'Cancel', icon: XGlyph }];
  return [];
}

/**
 * Dictation in the sidebar while Exec is in front, drawn exactly like the voice call dock: the same
 * status mark and status line, a quiet detail row, and round buttons only while there is something
 * to do. Collapsed, it is the mark with its buttons stacked under it.
 */
export function DictationDock({ pill, collapsed, onAction }: {
  pill: DictationPillName;
  collapsed: boolean;
  onAction: (action: DictationAction) => void;
}): React.JSX.Element {
  const retryFocusedRef = useRef(false);
  const retryBtnRef = useRef<HTMLButtonElement | null>(null);
  const dismissBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevPillRef = useRef(pill);
  useLayoutEffect(() => {
    const prev = prevPillRef.current;
    prevPillRef.current = pill;
    if (prev === 'failed' && pill === 'failed_expired' && retryFocusedRef.current) {
      retryFocusedRef.current = false;
      dismissBtnRef.current?.focus();
    } else if (pill !== 'failed') {
      retryFocusedRef.current = false;
    }
  }, [pill]);
  const mark = { bars: BARS[pill], unheard: pill === 'warning', error: pill === 'failed' || pill === 'failed_expired' };
  const controls = controlsFor(pill);
  const renderControls = (placement?: 'end'): React.JSX.Element[] => controls.map(({ action, label, icon, pillText }) => {
    if (pillText && !placement) {
      return (
        <Tooltip key={action} content={label} hasHoverIndication={false}>
          <button
            type="button"
            aria-label={label}
            onClick={() => onAction(action)}
            className={`inline-flex h-6 shrink-0 items-center justify-center rounded-pill bg-primary px-2.5 type-micro font-medium text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 motion-reduce:transition-none ${focusRing}`}
          >
            {pillText}
          </button>
        </Tooltip>
      );
    }
    const primaryCollapsed = Boolean(pillText && placement);
    const sizeClass = placement ? 'size-8' : pill === 'not_configured' ? 'size-6' : 'size-7';
    const buttonClass = primaryCollapsed
      ? `flex size-8 shrink-0 items-center justify-center rounded-pill bg-primary text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 motion-reduce:transition-none ${focusRing}`
      : `${round} ${sizeClass}`;
    return (
      <Tooltip key={action} content={label} {...(placement ? { placement } : {})} hasHoverIndication={false}>
        <button
          ref={action === 'retry'
            ? (node) => {
              if (node === null && retryBtnRef.current && retryBtnRef.current.ownerDocument.activeElement === retryBtnRef.current) {
                retryFocusedRef.current = true;
              }
              retryBtnRef.current = node;
            }
            : action === 'dismiss'
              ? dismissBtnRef
              : undefined}
          type="button"
          aria-label={label}
          onFocus={action === 'retry' ? () => { retryFocusedRef.current = true; } : undefined}
          onBlur={action === 'retry' ? (event) => { if (event.currentTarget.isConnected) retryFocusedRef.current = false; } : undefined}
          onClick={() => onAction(action)}
          className={buttonClass}
        >
          <Icon icon={icon} size="sm" color="inherit" />
        </button>
      </Tooltip>
    );
  });

  if (collapsed) {
    return (
      <div role="group" aria-label="Dictation" data-testid="dictation-dock-collapsed" className="flex w-full select-none flex-col items-center gap-2 px-2">
        <Tooltip content={`${DICTATION_WORDS[pill]} - ${DICTATION_DETAIL[pill]}`} placement="end" hasHoverIndication={false}>
          <span><VoiceStatusMark {...mark} size="md" /></span>
        </Tooltip>
        <span className="sr-only" role="status">{DICTATION_SPOKEN[pill]}</span>
        {renderControls('end')}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Dictation" data-testid="dictation-dock" className="flex w-full select-none flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <VoiceStatusMark {...mark} size="sm" />
        <VoiceStatusLine text={DICTATION_WORDS[pill]} arming={false} className="flex-1 text-foreground" />
        {controls.length > 0 ? <div className="flex shrink-0 items-center gap-1">{renderControls()}</div> : null}
      </div>
      <span className="truncate type-micro text-muted-foreground">{DICTATION_DETAIL[pill]}</span>
      <span className="sr-only" role="status">{DICTATION_SPOKEN[pill]}</span>
    </div>
  );
}
