/**
 * Sending a prompt from the one prompt box to a Terminal agent.
 *
 * The prompt box offers chat agents and Terminal agents in the same selector,
 * so what a person types has to reach either kind. A chat agent takes a
 * structured turn through the Harness Host; a Terminal agent is a full-screen
 * program on a PTY whose only input is the keyboard. So a prompt aimed at one
 * is delivered the way a person would deliver it: typed into the input box the
 * agent is already showing, then submitted with Enter.
 *
 * **Typed, never pasted.** This used to wrap the prompt in a bracketed-paste
 * sequence, which is how a terminal emulator delivers a paste. That was wrong:
 * bracketed paste only works when the program has asked for it, and a program
 * that has not sees the escape bytes as text. The agents we launch printed
 * `^[[200~Hi^[[201~` into their input box - the prompt arrived, wearing the
 * wrapper. Plain keystrokes are what every one of them understands, so plain
 * keystrokes is what this sends.
 *
 * This module is pure. It owns the two decisions that must not be re-invented
 * per call site - what bytes a prompt becomes, and which terminal a prompt is
 * aimed at - while the session lifecycle stays with the owner in
 * `editor/TerminalPane.tsx`.
 */

/** A Terminal agent the prompt box can be aimed at. */
export interface TerminalPromptAgent {
  /** Opaque catalog id. The only launch input the renderer ever supplies. */
  id: string;
  name: string;
  icon: string;
  /**
   * True when this agent's vendor documents starting it with a prompt.
   *
   * Answered by native code, which owns the reviewed argument form. A message
   * delivered that way is a contract - the process starts holding it, or fails
   * to start - so it is always preferred over typing, which can only infer
   * when a program began reading its keyboard.
   */
  acceptsLaunchPrompt?: boolean;
}

/**
 * The longest message that may be placed on a command line.
 *
 * Mirrors `MAX_LAUNCH_PROMPT_BYTES` in `src-tauri/src/terminal_agents.rs`.
 */
export const MAX_LAUNCH_PROMPT_LENGTH = 16 * 1024;

/**
 * Whether a message can be delivered by starting the agent with it.
 *
 * The same rule native code enforces, applied here so the composer picks the
 * delivery that will be accepted rather than finding out by being refused. A
 * message beginning with `-` is an option to every argument parser, so it is
 * typed instead.
 */
export function launchPromptDeliverable(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0
    && trimmed.length <= MAX_LAUNCH_PROMPT_LENGTH
    && !trimmed.startsWith('-');
}

/**
 * The key that submits what was typed.
 *
 * Carriage return, which is what Enter sends on a terminal. Sent as its own
 * write so the prompt is complete in the input box before it is submitted.
 */
export const TERMINAL_SUBMIT_KEY = '\r';

/**
 * The keystrokes for a prompt: exactly the characters a person would type.
 *
 * Two rules, and both exist because a terminal has no concept of a message:
 *
 * - **No control bytes.** Escape, backspace and friends are commands to the
 *   program, not text, so a prompt cannot be allowed to carry them. Tab is
 *   dropped with them: in a TUI it moves focus or completes, it does not indent.
 * - **One line.** A newline is Enter, and Enter submits. A multi-line prompt
 *   typed literally would submit its first line and leave the rest half-typed,
 *   so line breaks become single spaces and the whole prompt arrives as one
 *   message.
 */
export function terminalPromptKeystrokes(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

interface TerminalTabLike {
  kind: string;
  pausedByArchive?: true;
  threadId?: string | null;
  slotId?: string;
  launch?: { kind: string; agentId?: string };
}

export interface TerminalAgentTabRef {
  threadId: string;
  slotId: string;
}

/**
 * The terminal already running this agent in this worktree, if there is one.
 *
 * A prompt reuses the terminal a person is looking at rather than opening
 * another copy of the same agent beside it.
 */
export function findTerminalAgentTab<T extends TerminalTabLike>(
  tabs: readonly T[],
  threadId: string,
  agentId: string,
): T | null {
  return tabs.find((tab) =>
    tab.kind === 'terminal'
    && !tab.pausedByArchive
    && tab.threadId === threadId
    && tab.launch?.kind === 'agent'
    && tab.launch.agentId === agentId) ?? null;
}

/**
 * The slot a prompt-opened terminal for this agent uses.
 *
 * Derived rather than minted so opening one twice in the same interaction
 * cannot produce two terminals: the tab model already treats (thread, slot) as
 * the identity of a terminal.
 */
export function terminalPromptSlotId(threadId: string, agentId: string): string {
  return `pty:agent:${threadId}:${agentId}`;
}
