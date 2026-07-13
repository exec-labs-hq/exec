/**
 * Hub sidebar — Live-now card, grouped session history, and the nav rail.
 * Renders: the pulsing "● Live now" card (any live FSM state), the
 * Today/Yesterday/This-week session groups, and the five nav destinations.
 * Why: the hub is "rarely open" (report §5.3); when it is, the sidebar must
 * answer "what is happening right now?" first (pinned pulsing card), then
 * "what happened before?" (date groups), then settings.
 * How it fits: main.tsx mirrors state:changed into props → this renders them;
 * clicks call back into main.tsx's router / collapseToPill (no logic here).
 */
import { Fragment } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { IconName, IconType } from '@astryxdesign/core/Icon';
import type { SessionState } from '../shared/events.js';
import { CollapseGlyph, MemoryGlyph, ProfileGlyph, SettingsGlyph, SkillsGlyph } from '../shared/icons.js';

/** One remembered session row; ts is when the hub first saw it (client clock —
 * good enough for grouping until the core exposes stored timestamps). */
export interface SessionEntry {
  id: string;
  ts: number;
}

/** Everything the sidebar renders arrives as props — it holds no state. */
export interface SidebarProps {
  /** Session id when a conversation is on foot; null hides the live card. */
  liveId: string | null;
  /** Latest FSM state — drives the card's data-state accent + label. */
  state: SessionState;
  /** Sessions witnessed on the event stream this run (id → first-seen ts). */
  sessions: ReadonlyMap<string, number>;
  /** Nav key of the showing static page; '' when the live view is up. */
  activePage: string;
  /** Router callback: 'live' | 'session:<id>' | a nav key. */
  onNavigate: (target: string) => void;
  /** Reverse Flow F: hand the session back to the pill. */
  onCollapse: () => void;
}

// --- date grouping (client-side, per spec) -------------------------------------

/** Bucket a timestamp into the report's three history groups. Sessions older
 * than a week are dropped from the rail (full history needs a session store
 * in the TS core — see the history note in main.tsx). */
function groupOf(ts: number, now: Date): 'Today' | 'Yesterday' | 'This week' | null {
  const day = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.floor((day(now) - day(new Date(ts))) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return 'This week';
  return null;
}

/** Bucket + order the witnessed sessions for render (newest first per group). */
function groupSessions(sessions: ReadonlyMap<string, number>): Array<[string, SessionEntry[]]> {
  const now = new Date();
  const buckets = new Map<string, SessionEntry[]>();
  for (const [id, ts] of sessions) {
    const g = groupOf(ts, now);
    if (!g) continue;
    const list = buckets.get(g) ?? [];
    list.push({ id, ts });
    buckets.set(g, list);
  }
  const out: Array<[string, SessionEntry[]]> = [];
  for (const name of ['Today', 'Yesterday', 'This week']) {
    const list = buckets.get(name);
    if (list) out.push([name, list.sort((a, b) => b.ts - a.ts)]);
  }
  return out;
}

// --- nav items ------------------------------------------------------------------

/** Sidebar destinations, in the report's order. Keys match main.tsx routes.
 * `icon` is whatever Astryx's <Icon> accepts: a semantic name it resolves from
 * the theme registry ('microphone', 'wrench'), or an SVG component for the
 * destinations that have no semantic name (see ../shared/icons.ts). */
const NAV: ReadonlyArray<readonly [key: string, label: string, icon: IconName | IconType]> = [
  ['memory', 'Memory', MemoryGlyph],
  ['skills', 'Skills', SkillsGlyph],
  ['voice', 'Voice & Audio', 'microphone'],
  ['perms', 'Tools & Perms', 'wrench'],
  ['settings', 'Settings', SettingsGlyph],
  ['profile', 'Profile', ProfileGlyph],
];

// --- shared row/heading styles ------------------------------------------------------

/** One skin for every clickable rail row (history rows, collapse, nav) — a
 * single string so the call sites can never drift apart. 7px has no spacing
 * step, hence the arbitrary py. Display is added per call site: history rows
 * stay `block`, icon+label rows go `flex` (RAIL_ROW_ICON) so the icons form a
 * single left-aligned column and every label starts at the same x. */
const RAIL_ROW =
  'w-full cursor-pointer rounded-lg px-2.5 py-[7px] text-left text-text-primary hover:bg-stroke';

/** Icon+label rows: fixed gap after the 16px icon lines the labels up. */
const RAIL_ROW_ICON = `flex items-center gap-2.5 ${RAIL_ROW}`;

/** Group headings ("Sessions", "Today", …) share one indent so the rail scans
 * as one list. */
const GROUP_HEAD = 'type-hint mx-1 mt-2 mb-1';

// --- component --------------------------------------------------------------------

/** The rail. Session history is event-witnessed only — real stored history
 * needs a session store in the TS core (see the history note in main.tsx),
 * so the empty state below stays honest until one lands. */
export function Sidebar({
  liveId,
  state,
  sessions,
  activePage,
  onNavigate,
  onCollapse,
}: SidebarProps): React.JSX.Element {
  const groups = groupSessions(sessions);
  return (
    <>
      {/* The dot pulses in the state's color — data-state on this `group`
          drives the group-data-[state=…] swaps on the dot, same ember/
          periwinkle/amber language as the pill's glow. */}
      <button
        className={
          'live-card group flex w-full cursor-pointer items-center gap-2 rounded-card ' +
          'border border-stroke px-3 py-2.5 text-left text-text-primary'
        }
        hidden={liveId === null}
        data-state={state}
        onClick={() => onNavigate('live')}
      >
        {/* Color changes cross-fade over 400ms (glow rule §4.2: never hard-cut);
            the idle breathe keyframes stay in hub.css (opacity-only loop). */}
        <span
          className={
            'h-2 w-2 rounded-full bg-accent-listen ' +
            'transition-[background-color] duration-400 ease-resize ' +
            'group-data-[state=thinking]:bg-accent-agent ' +
            'group-data-[state=speaking]:bg-accent-agent ' +
            'group-data-[state=acting]:bg-accent-act ' +
            'animate-[live-breathe_1200ms_ease-in-out_infinite]'
          }
        />
        <span className="type-caption">Live now</span>
        <span className="type-hint ml-auto">{state.replace(/_/g, ' ')}</span>
      </button>
      {/* Shown only alongside the live card: collapsing makes sense exactly when
          a session is on foot (otherwise the hub ✕ already parks everything). */}
      <button
        className={`collapse-pill type-button ${RAIL_ROW_ICON}`}
        hidden={liveId === null}
        onClick={onCollapse}
      >
        <Icon icon={CollapseGlyph} size="sm" color="secondary" />
        Collapse to pill
      </button>
      <div className="side-group">
        <h2 className={GROUP_HEAD}>Sessions</h2>
        <div className="session-groups">
          {groups.length === 0 ? (
            <p className="type-caption text-text-dim">Sessions appear here as you talk.</p>
          ) : (
            groups.map(([name, entries]) => (
              <Fragment key={name}>
                <h3 className={GROUP_HEAD}>{name}</h3>
                {entries.map((e) => (
                  <button
                    key={e.id}
                    className={`type-caption block ${RAIL_ROW}`}
                    onClick={() => onNavigate(`session:${e.id}`)}
                  >
                    {new Date(e.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                  </button>
                ))}
              </Fragment>
            ))
          )}
        </div>
      </div>
      {/* mt-auto sinks the settings cluster to the bottom of the rail */}
      <nav className="mt-auto flex flex-col gap-0.5">
        {NAV.map(([key, label, icon]) => (
          <button
            key={key}
            className={`type-button ${RAIL_ROW_ICON}${activePage === key ? ' bg-stroke' : ''}`}
            data-page={key}
            onClick={() => onNavigate(key)}
          >
            <Icon icon={icon} size="sm" color="secondary" />
            {label}
          </button>
        ))}
      </nav>
    </>
  );
}
