/** Final Plan editor rail facts ownership.
 * The derived facts the rail shows about a plan.
 *
 * Two small, pure concerns live here so the rail stays presentational: how a
 * timestamp is worded, and what the checklist in the live document says.
 */
import { withoutTaskMarkers } from '../../../workspace/documents/canvas/public.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Beyond this, a relative time stops being useful and a date is clearer. */
const RELATIVE_LIMIT = 7 * DAY;

const ABSOLUTE = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const ABSOLUTE_WITH_YEAR = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const EXACT = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" });

export interface PlanTimestamp {
  /** What the row shows. */
  label: string;
  /** The unabbreviated value, for the row's tooltip. */
  exact: string;
}

/**
 * Word a timestamp for a rail row.
 *
 * Recent times are relative because "2h ago" answers the question a person is
 * actually asking. Older ones are absolute because "43d ago" does not, and
 * requires arithmetic to turn into a date. The exact value is always available
 * on hover, so the short form never costs information.
 */
export function planTimestamp(iso: string | undefined, now = Date.now()): PlanTimestamp | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const date = new Date(at);
  const exact = EXACT.format(date);
  const elapsed = now - at;

  // A clock skew between this device and the API can put a server timestamp
  // slightly in the future. "in 3 seconds" would be alarming and meaningless.
  if (elapsed < MINUTE) return { label: "just now", exact };
  if (elapsed < RELATIVE_LIMIT) {
    if (elapsed < HOUR) return { label: `${Math.floor(elapsed / MINUTE)}m ago`, exact };
    if (elapsed < DAY) return { label: `${Math.floor(elapsed / HOUR)}h ago`, exact };
    return { label: `${Math.floor(elapsed / DAY)}d ago`, exact };
  }
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return { label: (sameYear ? ABSOLUTE : ABSOLUTE_WITH_YEAR).format(date), exact };
}

export interface DocumentProperty {
  key: string;
  value: string;
}

/**
 * Read a leading YAML frontmatter block as flat display rows.
 *
 * Deliberately minimal, and deliberately read-only. Frontmatter is shown so a
 * person can see what is in their file; it is not edited here, because status,
 * priority, and owner are owned by the API and a second writable copy of them
 * would be a second source of truth.
 *
 * Only flat `key: value` pairs are surfaced. Nested maps and sequences are
 * skipped rather than flattened into something that looks editable and is not.
 */
export function parseFrontmatter(markdown: string): DocumentProperty[] {
  if (!markdown.startsWith("---\n")) return [];
  const end = markdown.indexOf("\n---", 3);
  if (end < 0) return [];
  const properties: DocumentProperty[] = [];
  for (const line of markdown.slice(4, end).split("\n")) {
    // An indented line belongs to a nested structure this view does not show.
    if (!line.trim() || line.startsWith(" ") || line.startsWith("\t") || line.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const value = line.slice(separator + 1).trim().replace(/^["']|["']$/g, "");
    if (!value) continue;
    properties.push({ key: line.slice(0, separator).trim(), value });
  }
  return properties;
}

export interface ChecklistItem {
  /** The durable `exec:task` id when the line carries one, else its position. */
  id: string;
  title: string;
  done: boolean;
}

export interface Checklist {
  items: ChecklistItem[];
  done: number;
}

/**
 * Matches a GFM task line. The `exec:task` marker is optional here on purpose:
 * a person can type a checklist item before the engine has given it an id, and
 * the rail should show it immediately rather than waiting for a confirm.
 */
const TASK_LINE = /^\s*[-*+]\s*\[([ xX])\]\s*(.+?)\s*$/;
const TASK_ID = /<!--\s*exec:task=([A-Za-z0-9._-]+)\s*-->/;

/**
 * Read the checklist out of the live document.
 *
 * Parsed from the draft rather than from `detail.subPlans`, because sub-plans
 * only exist after a confirm. Reading the document means the rail reflects what
 * is on screen right now, which is the only thing a person can act on.
 */
export function parseChecklist(markdown: string): Checklist {
  const items: ChecklistItem[] = [];
  let done = 0;
  const lines = markdown.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = TASK_LINE.exec(lines[index]!);
    if (!match) continue;
    const title = withoutTaskMarkers(match[2]!).trim();
    if (!title) continue;
    const isDone = match[1]!.toLowerCase() === "x";
    if (isDone) done += 1;
    items.push({
      id: TASK_ID.exec(match[2]!)?.[1] ?? `line-${index}`,
      title,
      done: isDone,
    });
  }
  return { items, done };
}
