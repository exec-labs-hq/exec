import { ptyWrite, ptyWriteAgentPrompt } from '../../../platform/tauri/terminal/pty.js';
import { TERMINAL_SUBMIT_KEY, terminalPromptKeystrokes } from '../model/prompt.js';
import {
  inputReadiness,
  PROMPT_DIALOG_WAIT_MS,
  PROMPT_ECHO_TIMEOUT_MS,
  PROMPT_POLL_MS,
  PROMPT_START_TIMEOUT_MS,
  PROMPT_SUBMIT_DELAY_MS,
  showsStartupDialog,
} from '../model/terminal-delivery.js';
import { terminalOwner, terminalScreenText } from './terminalRuntime.js';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function liveWireId(threadId: string, slotId: string): string | null {
  const session = terminalOwner.snapshot(threadId, slotId);
  return session?.state === 'live' ? session.wireId : null;
}

function whenTerminalLive(threadId: string, slotId: string): Promise<string | null> {
  const immediate = liveWireId(threadId, slotId);
  if (immediate) return Promise.resolve(immediate);
  if (terminalOwner.snapshot(threadId, slotId)?.state === 'closed') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (wireId: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(wireId);
    };
    const timer = setTimeout(() => settle(null), PROMPT_START_TIMEOUT_MS);
    const unsubscribe = terminalOwner.subscribe(() => {
      const wireId = liveWireId(threadId, slotId);
      if (wireId) settle(wireId);
      else if (terminalOwner.snapshot(threadId, slotId)?.state === 'closed') settle(null);
    });
  });
}

/** Native accepted the reviewed agent command, including its launch prompt. This does not wait for its work. */
export async function confirmTerminalLaunch(threadId: string, slotId: string, agentName: string): Promise<void> {
  const wireId = await whenTerminalLive(threadId, slotId);
  const session = terminalOwner.snapshot(threadId, slotId);
  if (wireId && session?.state === 'live' && session.wireId === wireId && session.refs > 0) return;
  throw new Error(`${agentName} could not be started. Check its terminal and try again.`);
}

async function whenReadyForInput(
  threadId: string,
  slotId: string,
  wireId: string,
): Promise<'ready' | 'silent' | 'gone'> {
  const startedAt = Date.now();
  let firstOutputAt: number | null = null;
  while (true) {
    if (liveWireId(threadId, slotId) !== wireId) return 'gone';
    const progress = terminalOwner.outputProgress(threadId, slotId);
    if (progress && progress.bytes > 0 && firstOutputAt === null) firstOutputAt = Date.now();
    const readiness = inputReadiness({
      bytes: progress?.bytes ?? 0,
      firstOutputAt,
      lastOutputAt: progress?.at ?? 0,
      startedAt,
      now: Date.now(),
    });
    if (readiness !== 'wait') return readiness;
    await delay(PROMPT_POLL_MS);
  }
}

/**
 * First-run dialogs (such as "trust this folder") look like a quiet, ready terminal
 * but swallow typed text. Wait until the person has answered, then until the
 * program repaints and goes quiet again.
 */
async function whenPastStartupDialog(
  threadId: string,
  slotId: string,
  wireId: string,
): Promise<'ready' | 'gone' | 'blocked'> {
  const deadline = Date.now() + PROMPT_DIALOG_WAIT_MS;
  let sawDialog = false;
  while (showsStartupDialog(terminalScreenText(threadId, slotId)) && Date.now() < deadline) {
    sawDialog = true;
    if (liveWireId(threadId, slotId) !== wireId) return 'gone';
    await delay(PROMPT_POLL_MS * 4);
  }
  if (showsStartupDialog(terminalScreenText(threadId, slotId))) return 'blocked';
  if (!sawDialog) return 'ready';
  const settled = await whenReadyForInput(threadId, slotId, wireId);
  return settled === 'gone' ? 'gone' : 'ready';
}

async function whenEchoed(
  threadId: string,
  slotId: string,
  wireId: string,
  bytesBefore: number,
): Promise<'echoed' | 'silent' | 'gone'> {
  const deadline = Date.now() + PROMPT_ECHO_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (liveWireId(threadId, slotId) !== wireId) return 'gone';
    if ((terminalOwner.outputProgress(threadId, slotId)?.bytes ?? 0) > bytesBefore) return 'echoed';
    await delay(PROMPT_POLL_MS);
  }
  return 'silent';
}

/**
 * Writes prompt text to the live terminal PTY.
 * Note: Newline flattening and carriage-return sanitization are performed upstream
 * in `terminalPromptKeystrokes` (model/prompt.ts), preserving single-line delivery invariants.
 */
export async function sendTerminalPrompt(
  threadId: string,
  slotId: string,
  agentName: string,
  text: string,
  submit = true,
): Promise<void> {
  const keystrokes = terminalPromptKeystrokes(text);
  if (!keystrokes) return;
  await deliverTerminalPrompt(threadId, slotId, agentName, (wireId) => ptyWrite(wireId, keystrokes), submit);
}

export async function sendTerminalContinuation(
  threadId: string,
  slotId: string,
  agentName: string,
  ticketId: string,
): Promise<void> {
  await deliverTerminalPrompt(threadId, slotId, agentName, (wireId) => ptyWriteAgentPrompt(wireId, ticketId));
}

/** The shared bounded wait, write, echo, recheck, and submit ordering. */
export async function deliverTerminalPrompt(
  threadId: string,
  slotId: string,
  agentName: string,
  write: (wireId: string) => Promise<void>,
  submit = true,
): Promise<void> {
  const stopped = new Error(`${agentName} stopped before it received that message.`);
  const wireId = await whenTerminalLive(threadId, slotId);
  if (!wireId) {
    if (terminalOwner.snapshot(threadId, slotId)?.state === 'closed') throw stopped;
    throw new Error(`${agentName} hasn't finished starting. Try forking again.`);
  }
  const readiness = await whenReadyForInput(threadId, slotId, wireId);
  if (readiness === 'gone') throw stopped;
  if (readiness === 'silent') throw new Error(`${agentName} hasn't finished starting. Send this again in a moment.`);
  const past = await whenPastStartupDialog(threadId, slotId, wireId);
  if (past === 'gone') throw stopped;
  if (past === 'blocked') throw new Error('Complete the startup dialog in the terminal, then send this again.');
  const bytesBefore = terminalOwner.outputProgress(threadId, slotId)?.bytes ?? 0;
  await write(wireId);
  if (!submit) return;
  const echo = await whenEchoed(threadId, slotId, wireId, bytesBefore);
  if (echo === 'gone') throw stopped;
  if (echo === 'silent') throw new Error(`${agentName} didn't take that message. Try sending it again.`);
  await delay(PROMPT_SUBMIT_DELAY_MS);
  if (liveWireId(threadId, slotId) !== wireId) throw stopped;
  await ptyWrite(wireId, TERMINAL_SUBMIT_KEY);
}
