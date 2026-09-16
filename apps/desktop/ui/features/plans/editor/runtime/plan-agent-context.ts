/** Final Plan editor agent-context ownership.
 * The context a plan hands to an agent, as text.
 *
 * Two destinations read a plan prompt, and they know different amounts. A chat
 * turn already carries the whole plan body (`usePlanBrainstorm.buildPrompt`), so
 * it needs only the part of the plan being discussed. A Terminal agent is a
 * program on a PTY that has been told nothing: it needs to be told which plan
 * this is and where the plan's files are, in paths relative to the worktree it
 * was started in.
 *
 * So the part both destinations need is built once and put in the composer,
 * where the person reads and edits it before pressing Send. What only a
 * terminal needs is added to that text on its way out, the same way the chat
 * path wraps it.
 *
 * This module is pure.
 */

/** Where a plan's files live, relative to the worktree root. */
export function planFilePath(slug: string): string {
  return `.exec/plans/${slug}/plan.md`;
}

/** Where the review comments Exec generates for a plan live. */
export function planNotesPath(slug: string): string {
  return `.exec/plans/${slug}/notes.md`;
}

/**
 * The visible text `Send to agent` puts in the composer.
 *
 * The section and the quoted line are what "this part of the plan" means, and
 * they are stated in the text rather than only in the composer's anchor chip,
 * because the chip is not what reaches the agent.
 */
export function planThreadHandoff({
  section,
  excerpt,
  thread,
}: {
  section: string;
  excerpt: string;
  thread: string;
}): string {
  const quoted = excerpt.trim();
  return [
    section.trim() ? `Section: ${section.trim()}` : null,
    quoted && quoted !== section.trim() ? `Quoted from the plan: "${quoted}"` : null,
    section.trim() || quoted ? "" : null,
    "Comment thread:",
    thread.trim(),
  ].filter((line) => line !== null).join("\n");
}

/**
 * The prompt a Terminal agent receives.
 *
 * The plan files are named read-only deliberately. `plan.md` has one writer -
 * the plan document on this surface - and an editor holding a draft would
 * overwrite whatever a terminal wrote into that file without ever noticing it
 * had changed. An instruction is not enforcement, so this says it plainly and
 * asks for the answer in the terminal instead.
 */
export function planTerminalPrompt({
  planKey,
  title,
  slug,
  message,
}: {
  planKey: string;
  title: string;
  slug: string | null;
  message: string;
}): string {
  return [
    `You are helping with the Exec plan ${planKey} "${title}".`,
    ...(slug
      ? [
        `Plan file (read-only): ${planFilePath(slug)}`,
        `Review comments (read-only): ${planNotesPath(slug)}`,
        "Read them for context. Do not edit them, and do not edit any other file.",
      ]
      : ["Do not edit any file."]),
    "Answer here in the terminal.",
    "",
    message.trim(),
  ].join("\n");
}
