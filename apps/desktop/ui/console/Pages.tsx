/**
 * Static v1 console pages — the destinations that still have no content of their
 * own. All honest placeholders: a primary-family title and a TODO body, sharing
 * one renderer so the pages cannot drift in shape.
 * Why: the sidebar needs real destinations now so navigation ships; content
 * lands page-by-page later.
 * How it fits: main.tsx routes → <PlaceholderPage spec>. Everything under a
 * settings route, including OS permissions, now lives in SettingsPage and the
 * `settings/` primitives instead.
 */
export { MemoryPage } from './MemoryPage.js';

/** Shared primary-family title exported so SessionView cannot drift. */
export const PAGE_TITLE = 'mt-3 mb-5 font-display text-[28px] leading-[1.2] font-normal';

/** One dim TODO row, shared by every placeholder page. */
const TODO_LINE = 'type-caption my-1 text-muted-foreground';

/** What a v1 page renders: title plus honest TODO lines. */
export interface PageSpec {
  title: string;
  /** Each line becomes one dim TODO row — what this page will do, truthfully. */
  todo: string[];
}

/**
 * The static destinations that are not settings routes.
 *
 * Skills, Voice, Permissions, and Settings used to appear here too. They now
 * resolve through `SettingsPage`, so keeping their specs would leave two
 * competing renderers for the same route.
 */
export const PAGES: Record<string, PageSpec> = {
  memory: {
    title: 'Memory',
    todo: [],   // MemoryPage renders its own content — not a placeholder.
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

/** One placeholder page: display title + dim TODO lines. */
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
