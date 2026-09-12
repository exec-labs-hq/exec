/**
 * Pure helpers for turning a Home outcome into a plan's portable identity and
 * for parsing a plan.md into the checklist the engine tracks. No IO here.
 */
import type { PublishDocumentInput, PublishSubPlanInput, SubPlanKind } from "../../shared/plan-types.js";

/**
 * The title a plan carries until a person names it.
 *
 * It doubles as the sentinel that tells an untouched draft from a real one, so
 * the value a plan is created with and the value the reuse check looks for can
 * never drift apart.
 */
export const UNTITLED_PLAN_TITLE = "Untitled plan";

/** Derive a human plan title from the typed outcome (first non-empty line). */
export function deriveTitle(prompt: string): string {
  const line = prompt
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  const title = (line ?? UNTITLED_PLAN_TITLE).slice(0, 200);
  return title;
}

/** A URL/path-safe slug matching the server's `^[a-z0-9]+(?:-[a-z0-9]+)*$`. */
export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "plan";
}

/**
 * Normalize a git remote into a stable, portable identity, SAFELY.
 *
 * Credentials are stripped and a trailing `.git` removed. Only the scheme and
 * host are lowercased; the path/owner/repo case is PRESERVED, because paths are
 * case-sensitive on many hosts and lowercasing could merge two distinct
 * repositories. An SSH `git@host:owner/repo` form is folded to `host/owner/repo`
 * so it matches its HTTPS twin. An empty remote means a local-only repository.
 */
export function normalizeRemote(remoteUrl: string | null | undefined): {
  canonicalRemote: string;
  origin: "remote" | "local";
} {
  const raw = (remoteUrl ?? "").trim();
  if (!raw) return { canonicalRemote: "", origin: "local" };

  let host = "";
  let path = "";
  const ssh = raw.match(/^[^@]+@([^:]+):(.+)$/);
  if (ssh && ssh[1] && ssh[2]) {
    host = ssh[1].toLowerCase();
    path = ssh[2];
  } else {
    try {
      const url = new URL(raw);
      host = url.host.toLowerCase();
      path = url.pathname.replace(/^\/+/, "");
    } catch {
      return { canonicalRemote: raw.replace(/\.git$/, ""), origin: "remote" };
    }
  }
  path = path.replace(/\.git$/, "").replace(/\/+$/, "");
  return { canonicalRemote: `${host}/${path}`, origin: "remote" };
}

/**
 * Crockford base32, minus I, L, O and U. A key is read aloud and typed into
 * chat, so the ambiguous glyph pairs are removed and the remaining alphabet
 * cannot accidentally spell a word.
 */
const KEY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const KEY_PREFIX = "EX-";

/** FNV-1a, 32-bit. Pure, dependency-free, and stable across engines. */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    // Multiply by the FNV prime (16777619) in 32-bit space without overflowing
    // the double: shifts and `>>> 0` keep every intermediate unsigned.
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function encodeKey(hash: number, length: number): string {
  let value = hash >>> 0;
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out = KEY_ALPHABET[value % 32] + out;
    value = Math.floor(value / 32);
  }
  return out;
}

/**
 * A short, human-quotable key for a plan, for example `EX-7QK2`.
 *
 * It is derived only from the plan's immutable id, so it is identical on every
 * device, every session, and every reload with nothing stored and no server
 * counter. That is the deliberate trade against a Jira-style incrementing
 * number: a sequence needs a per-organization column, and a client-side
 * sequence would renumber every later plan the moment an earlier one is
 * deleted, which would break the one property a key exists to provide.
 */
export function planKey(planId: string, length = 4): string {
  return KEY_PREFIX + encodeKey(fnv1a32(planId), length);
}

/**
 * Assign keys across a whole set of plans, widening ONLY on a real collision.
 *
 * Four characters is roughly a million values, so a collision is unlikely but
 * not impossible, and two plans showing the same key on one board would be a
 * correctness bug rather than a cosmetic one. Only a colliding group widens.
 * Unrelated plans retain their four-character key when a new collision appears,
 * which is essential when a person has already quoted that key elsewhere.
 */
export function planKeys(planIds: readonly string[]): Map<string, string> {
  const keys = new Map<string, string>();
  // The list read model is unique by id, but keeping this helper correct for a
  // caller that accidentally repeats an id prevents a duplicate from being
  // mistaken for a hash collision.
  let pending = [[...new Set(planIds)]];

  for (let length = 4; length <= 7 && pending.length > 0; length += 1) {
    const nextPending: string[][] = [];
    for (const group of pending) {
      const groupsByKey = new Map<string, string[]>();
      for (const id of group) {
        const key = planKey(id, length);
        const ids = groupsByKey.get(key);
        if (ids) ids.push(id);
        else groupsByKey.set(key, [id]);
      }
      for (const [key, ids] of groupsByKey) {
        if (ids.length === 1) keys.set(ids[0]!, key);
        else nextPending.push(ids);
      }
    }
    pending = nextPending;
  }

  // Unreachable in practice: an unresolved seven-character group requires a
  // genuine FNV-1a collision. Fall back only for that group, never for plans
  // that already have a unique short key. The complete immutable id is the
  // only guaranteed disambiguator after a genuine 32-bit hash collision.
  for (const group of pending) {
    for (const id of group) keys.set(id, KEY_PREFIX + id.toUpperCase());
  }
  return keys;
}

/** A parsed checklist item from a plan.md. */
export interface ParsedTask {
  execTaskId: string;
  title: string;
  kind: SubPlanKind;
  position: number;
}

const TASK_LINE = /^\s*[-*]\s*\[( |x|X)\]\s*(.*?)\s*<!--\s*exec:task=([A-Za-z0-9._-]+)\s*-->/;

/**
 * Parse a plan.md into checklist items. Kind is decided by the section heading
 * the item sits under: a "Verification" heading yields verification items (which
 * require evidence), everything else yields implementation items.
 */
export function parseTasks(markdown: string): ParsedTask[] {
  const tasks: ParsedTask[] = [];
  let kind: SubPlanKind = "implementation";
  let position = 0;
  const seen = new Set<string>();
  for (const line of markdown.split("\n")) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      kind = /verif/i.test(heading[1] ?? "") ? "verification" : "implementation";
      continue;
    }
    const match = line.match(TASK_LINE);
    if (!match) continue;
    const title = (match[2] ?? "").trim();
    const execTaskId = match[3] ?? "";
    if (!title || !execTaskId || seen.has(execTaskId)) continue; // ignore duplicate/blank ids
    seen.add(execTaskId);
    tasks.push({ execTaskId, title, kind, position: position++ });
  }
  return tasks;
}

/** Build the immutable document set + checklist for a confirm from a plan.md. */
export function buildSnapshot(markdown: string): {
  documents: PublishDocumentInput[];
  subPlans: PublishSubPlanInput[];
} {
  const tasks = parseTasks(markdown);
  const documents: PublishDocumentInput[] = [
    { logicalPath: "plan.md", kind: "plan", body: markdown },
  ];
  const subPlans: PublishSubPlanInput[] = [];
  for (const task of tasks) {
    const nn = String(task.position + 1).padStart(2, "0");
    const safeId = task.execTaskId.replace(/[^A-Za-z0-9._-]/g, "-");
    documents.push({
      logicalPath: `tasks/${nn}-${safeId}.md`,
      kind: "task",
      execTaskId: task.execTaskId,
      body: `- [ ] ${task.title} <!-- exec:task=${task.execTaskId} -->\n`,
    });
    subPlans.push({
      execTaskId: task.execTaskId,
      title: task.title,
      position: task.position,
      kind: task.kind,
    });
  }
  return { documents, subPlans };
}

/** A calm starter plan.md seeded from the outcome the user typed. */
export function planTemplate(title: string, prompt: string): string {
  const summary = prompt.trim() || "Describe the outcome and constraints here.";
  return [
    `# ${title}`,
    "",
    "## Summary",
    "",
    summary,
    "",
    "## Implementation",
    "",
    "- [ ] First implementation step <!-- exec:task=t1 -->",
    "",
    "## Verification",
    "",
    "- [ ] Builds and tests pass <!-- exec:task=v1 -->",
    "",
  ].join("\n");
}
