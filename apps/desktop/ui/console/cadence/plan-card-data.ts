/**
 * Pure derivations for a Kanban plan card. No IO, no React, no IPC, so every
 * rule here is directly testable and a restyle cannot change what a card says.
 *
 * The board's list read model carries no description, no checklist counts, and
 * no owner name. Rather than change the API, the card upgrades itself from the
 * plan detail that `planGet` already returns and the organization member list
 * that `organizationMembersList` already returns. These helpers turn those two
 * payloads into the exact strings and numbers the card renders.
 */
import type { PlanPriority, RemoteSubPlan, SubPlanStatus } from "../../shared/plan-types.js";

export const PLAN_PRIORITY_ORDER: readonly PlanPriority[] = [
  "none",
  "low",
  "medium",
  "high",
  "urgent",
];

export function planPriorityLabel(priority: PlanPriority): string {
  switch (priority) {
    case "urgent": return "Urgent";
    case "high": return "High";
    case "medium": return "Medium";
    case "low": return "Low";
    default: return "No priority";
  }
}

export const HARNESS_DISPLAY_NAMES: Record<string, string> = {
  codex: "Codex",
  claude_code: "Claude Code",
  pi: "Pi",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  kimi_code: "Kimi Code",
  grok_build: "Grok Build",
  antigravity: "Antigravity",
  antigravity_cli: "Antigravity",
  command_code: "Command Code",
  hermes: "Hermes",
  qwen_code: "Qwen Code",
  droid: "Droid",
  prime_agent: "Prime Agent",
  mistral_vibe: "Mistral Vibe",
  cursor: "Cursor",
  cloud_code: "Cloud Code",
};

export function formatHarnessName(harnessId: string): string {
  const normalized = (harnessId || "").trim().toLowerCase();
  if (HARNESS_DISPLAY_NAMES[normalized]) {
    return HARNESS_DISPLAY_NAMES[normalized];
  }
  return harnessId
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

/** Hard cap before CSS truncation. The ellipsis is drawn by `text-overflow`,
 *  at the card's real width; this cap only stops a pathological plan body from
 *  putting 40kB of text into a DOM node that shows 60 characters of it. */
const SUMMARY_MAX = 200;

/** Strip inline markdown to plain text. Block syntax is handled by the caller,
 *  which only ever passes a single paragraph. */
function stripInlineMarkdown(line: string): string {
  return line
    // Images before links: an image is a link with a leading `!`.
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/^>\s*/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "");
}

/**
 * The card's one-line description, taken from the confirmed plan body.
 *
 * It skips the document title and any `## Summary` style heading, then takes the
 * first real paragraph, because that is where a plan says what it is. Headings,
 * checklist items, code fences, and HTML comments are never summary text, so
 * they are skipped rather than rendered as a card's description.
 *
 * Returns an empty string when there is nothing to say, and the card then omits
 * the line entirely. There is deliberately no branch-name fallback: a generated
 * worktree branch like `wt-nd6qh` is not a description, and printing it in the
 * description slot tells the reader something false about the plan.
 */
export function planSummaryLine(body: string | null | undefined): string {
  const source = (body ?? "").trim();
  if (!source) return "";

  const paragraph: string[] = [];
  let inFence = false;
  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!line) {
      // A blank line ends the first paragraph, but only once one has started.
      if (paragraph.length > 0) break;
      continue;
    }
    if (line.startsWith("#")) continue; // any heading, including the title
    if (line.startsWith("<!--")) continue; // exec:task markers and notes
    if (/^\s*[-*+]\s*\[[ xX]\]/.test(line)) continue; // checklist item
    if (/^([-*_]\s*){3,}$/.test(line)) continue; // horizontal rule
    if (line.startsWith("|")) continue; // table row
    paragraph.push(line);
  }

  const text = stripInlineMarkdown(paragraph.join(" ")).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX).trimEnd()}...` : text;
}

export interface PlanProgress {
  done: number;
  total: number;
  blocked: number;
  /** 0 to 1, for the ring's arc. */
  fraction: number;
  tone: "success" | "act" | "danger" | "muted";
  /** Exact count, shown on hover/focus and inside the card's aria-label. */
  label: string;
}

/**
 * Checklist progress for the footer ring.
 *
 * A blocked check dominates the tone: it is the one state that needs a person,
 * so a plan that is 6 of 7 done with one blocked must not read as nearly
 * finished. Blocked checks still count toward neither done nor the arc, because
 * the arc answers "how much is finished", not "how much has been touched".
 */
export function planProgress(subPlans: readonly RemoteSubPlan[]): PlanProgress | null {
  const total = subPlans.length;
  if (total === 0) return null; // no ring at all rather than an empty circle

  let done = 0;
  let blocked = 0;
  for (const subPlan of subPlans) {
    const status: SubPlanStatus = subPlan.status;
    if (status === "done") done += 1;
    else if (status === "blocked") blocked += 1;
  }

  const fraction = done / total;
  const tone: PlanProgress["tone"] =
    blocked > 0 ? "danger" : done === total ? "success" : done > 0 ? "act" : "muted";

  const checks = `${done} of ${total} ${total === 1 ? "check" : "checks"} done`;
  const label = blocked > 0 ? `${checks}, ${blocked} blocked` : checks;

  return { done, total, blocked, fraction, tone, label };
}

/** Who a card attributes its work to. */
export interface PlanOwner {
  kind: "harness" | "person" | "unknown";
  /** Display name, already trimmed. Empty when nothing resolved. */
  name: string;
  /** Harness id, when `kind` is `harness`. */
  harnessId?: string;
  /** Avatar URL, when a person has one. */
  avatarUrl?: string;
  /** One or two letters for the fallback circle. */
  monogram: string;
}

export interface OrganizationMemberLike {
  user_id: string;
  display_name: string;
  avatar_url: string;
}

/** Verified identity already loaded by Clerk for the signed-in person. */
export interface CurrentUserLike {
  userId: string;
  displayName: string;
  avatarUrl: string;
}

/** Initials for the fallback circle: first letters of the first two words. */
export function monogramOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = words[0]?.[0] ?? "";
  const second = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return (first + second).toUpperCase();
}

/**
 * Resolve the footer identity, first match wins.
 *
 * 1. The plan is bound to a device-local worktree whose thread runs a harness.
 *    That is the only honest signal we have that an agent, not a person, is
 *    doing the work, so it outranks the human owner record.
 * 2. The plan owner is a known organization member with a display name.
 *    The avatar is used when available and otherwise falls back to a monogram.
 * 3. Nothing resolves: the footer keeps its trailing progress and age, but does
 *    not render an empty circle that would read as a broken avatar.
 */
export function resolvePlanOwner(input: {
  ownerUserId: string;
  harness?: { id: string; name: string } | null;
  member?: OrganizationMemberLike | null;
  currentUser?: CurrentUserLike | null;
}): PlanOwner {
  if (input.harness?.id) {
    const name = formatHarnessName(input.harness.name.trim() || input.harness.id);
    return { kind: "harness", name, harnessId: input.harness.id, monogram: monogramOf(name) };
  }
  const mirroredMember = input.member;
  const currentUser = input.currentUser;
  // The local organization mirror can legitimately lag Clerk profile fields.
  // For the signed-in person's own plan, Clerk is a verified identity source
  // already in memory, so use it when the mirror has no readable name.
  const member = mirroredMember?.display_name.trim()
    ? mirroredMember
    : currentUser?.userId === input.ownerUserId && currentUser.displayName.trim()
      ? {
          user_id: currentUser.userId,
          display_name: currentUser.displayName,
          avatar_url: currentUser.avatarUrl,
        }
      : mirroredMember;
  if (member) {
    const name = member.display_name.trim();
    const avatarUrl = member.avatar_url.trim() || undefined;
    // Creator attribution needs a real readable identity, not merely an image
    // URL. Without a display name the card cannot tell the user who the person
    // is, so omit the identity instead of inventing a generic label.
    if (!name) return { kind: "unknown", name: "", monogram: "" };
    return {
      kind: "person",
      name,
      avatarUrl,
      monogram: monogramOf(name),
    };
  }
  return { kind: "unknown", name: "", monogram: "" };
}
