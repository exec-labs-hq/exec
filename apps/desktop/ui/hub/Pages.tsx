/**
 * Static v1 hub pages — Skills / Voice & Audio / Tools & Perms / Settings /
 * Profile. All honest placeholders (week-1 spike): a display-serif title and a
 * TODO body, sharing one renderer so the five pages cannot drift in shape.
 * Why: the sidebar needs real destinations now so navigation ships; content
 * lands page-by-page later. Tools & Perms is the one live bit: it renders the
 * OS-permission health rows from the latest perms:changed snapshot.
 * How it fits: main.tsx routes → <PlaceholderPage spec>; the perms route
 * renders <PermsPage perms>, whose rows re-render on every perms:changed
 * because main.tsx holds the usePerms() subscription for the whole window.
 */
import type { PermsChangedPayload } from '../shared/events.js';
export { MemoryPage } from './MemoryPage.js';

/** "Where the display font gets room to breathe" — the one place But Head
 * renders large (the pill caps at 22px). Exported so SessionView's title is
 * the same title; 28px/1.2 have no scale steps, hence the arbitrary values. */
export const PAGE_TITLE = 'mt-3 mb-5 font-display text-[28px] leading-[1.2] font-normal';

/** One dim TODO row — shared by the placeholder pages and PermsPage. */
const TODO_LINE = 'type-caption my-1 text-text-dim';

/** What a v1 page renders: title (But Head, 28px) + honest TODO lines. */
export interface PageSpec {
  title: string;
  /** Each line becomes one dim TODO row — what this page will do, truthfully. */
  todo: string[];
}

/** The six static destinations, in sidebar order. */
export const PAGES: Record<string, PageSpec> = {
  memory: {
    title: 'Memory',
    todo: [],   // MemoryPage renders its own content — not a placeholder.
  },
  skills: {
    title: 'Skills',
    todo: [
      'TODO: list installed skills with enable/disable toggles.',
      'TODO: per-skill permissions and example invocations.',
    ],
  },
  voice: {
    title: 'Voice & Audio',
    todo: [
      'TODO: input/output device pickers (core enumerates, hub renders).',
      'TODO: wake sensitivity + VAD threshold sliders.',
      'TODO: TTS voice picker with audition button.',
    ],
  },
  perms: {
    title: 'Tools & Perms',
    todo: [
      'TODO: per-tool allow/ask/deny matrix (mirrors HITL gates).',
      'TODO: approval history with risk badges.',
    ],
  },
  settings: {
    title: 'Settings',
    todo: [
      'TODO: hotkey remapping, launch-at-login, theme, sound cues.',
      'TODO: snooze defaults and sensitive-app blocklist.',
    ],
  },
  profile: {
    title: 'Profile',
    todo: [
      'TODO: name/voiceprint the agent addresses you by.',
      'TODO: account + model provider credentials.',
    ],
  },
};

// --- shared placeholder renderer ---------------------------------------------

/** One placeholder page: display title + dim TODO lines (all five share it). */
export function PlaceholderPage({ spec }: { spec: PageSpec }): React.JSX.Element {
  return (
    <>
      <h1 className={PAGE_TITLE}>{spec.title}</h1>
      {spec.todo.map((line) => (
        <p key={line} className={TODO_LINE}>
          {line}
        </p>
      ))}
    </>
  );
}

// --- Tools & Perms: the one live placeholder -----------------------------------

/** ✓/⚠ health row for one macOS grant. `ok == null` catches both null (an
 * unobservable grant — mic/screen today) and undefined (no perms:changed event
 * yet) — both show "…" rather than guessing a state the core never reported. */
function PermRow({ label, ok }: { label: string; ok: boolean | null | undefined }): React.JSX.Element {
  const glyph = ok == null ? '…' : ok ? '✓' : '⚠';
  // Unknown dims the WHOLE row (glyph + label — nothing to report yet);
  // known states color only the glyph: green = granted, amber = fix needed.
  const rowTint = ok == null ? ' text-text-dim' : '';
  const glyphTint = ok == null ? '' : ok ? ' text-success' : ' text-accent-act';
  return (
    // Concatenation, not a template literal: Tailwind's scanner drops a class
    // glued to `${` (gap-2.5/text-center would vanish from the build).
    <div className={'type-caption flex items-center gap-2.5' + rowTint}>
      <span className={'w-4 text-center' + glyphTint}>{glyph}</span>
      {label}
    </div>
  );
}

/** The Tools & Perms page: health rows first (they are why this page exists
 * today), TODO lines after. `perms` is null until the first perms:changed. */
export function PermsPage({ perms }: { perms: PermsChangedPayload | null }): React.JSX.Element {
  const spec = PAGES['perms'] ?? { title: 'Tools & Perms', todo: [] };
  return (
    <>
      <h1 className={PAGE_TITLE}>{spec.title}</h1>
      <div className="mb-5 flex flex-col gap-1.5">
        <h2 className="type-hint">OS permission health</h2>
        <PermRow label="Microphone" ok={perms?.mic} />
        <PermRow label="Accessibility" ok={perms?.accessibility} />
        <PermRow label="Screen Recording" ok={perms?.screen} />
      </div>
      {spec.todo.map((line) => (
        <p key={line} className={TODO_LINE}>
          {line}
        </p>
      ))}
    </>
  );
}
