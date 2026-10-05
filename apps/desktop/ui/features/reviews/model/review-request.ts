export type ReviewScope = 'worktree';

export interface ReviewRequest {
  scope: ReviewScope;
}

/** Where one review runs: a managed chat or a terminal agent. One reviewer only. */
export type ReviewDestination =
  | {
    kind: 'managed';
    harnessId: string;
    modelId: string | null;
    /** Vendor-native effort, or null when the model has no effort dial. */
    effort: string | null;
    /** `Claude Code / Opus 4 / High`, written into the report. */
    reviewer: string;
  }
  | {
    kind: 'terminal';
    agentId: string;
    agentName: string;
    icon: string;
    acceptsLaunchPrompt: boolean;
    modelId: 'native-default';
    reviewer: string;
  };

/** What a new review session is told beyond "use the skill". */
export interface ReviewPromptInput {
  /** The id the report file must use, from `newReviewReportId`. */
  reportId: string;
  /** The plan the workspace is building, or null. */
  planFolder: string | null;
  /** This workspace's newest review of the same plan, when known. */
  previousReportId: string | null;
  reviewer: string;
}

/** The report format allows 1 to 80 characters. */
export const MAX_REVIEWER_CHARS = 80;

/** `Claude Code / Opus 4 / High`, without empty parts, at most 80 characters. */
export function reviewerLabel(parts: readonly (string | null | undefined)[]): string {
  const label = parts.filter((part): part is string => Boolean(part && part.trim())).join(' / ');
  const characters = Array.from(label || 'Coding agent');
  return characters.length <= MAX_REVIEWER_CHARS ? characters.join('') : characters.slice(0, MAX_REVIEWER_CHARS).join('').trimEnd();
}

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * A sortable, unique report id: the UTC time and 4 random characters, for
 * example `20261003-143015-k3x9`. `random` returns 4 bytes.
 */
export function newReviewReportId(
  now: Date,
  random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(4)),
): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const suffix = Array.from(random().slice(0, 4), (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
  return `${date}-${time}-${suffix}`;
}

/** The instruction every new review session receives. */
export function reviewPrompt(input: ReviewPromptInput): string {
  return [
    'Review the changes in this worktree. Use the exec-reviewer-guide skill.',
    [
      `Report id: ${input.reportId}`,
      `Plan: ${input.planFolder ?? 'none'}`,
      ...(input.previousReportId === null ? [] : [`Previous review: ${input.previousReportId}`]),
      `Reviewer: ${input.reviewer}`,
    ].join('\n'),
  ].join('\n\n');
}

export function reviewModalTitle(_scope: ReviewScope): string {
  return 'Review changes';
}
