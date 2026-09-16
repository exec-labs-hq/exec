import { ptyWrite, ptyWriteAgentPrompt } from '../../../platform/tauri/terminal/pty.js';
import { TERMINAL_SUBMIT_KEY, terminalPromptKeystrokes } from '../model/prompt.js';
import {
  inputReadiness,
  PROMPT_ECHO_TIMEOUT_MS,
  PROMPT_POLL_MS,
  PROMPT_START_TIMEOUT_MS,
  PROMPT_SUBMIT_DELAY_MS,
} from '../model/terminal-delivery.js';
import { terminalOwner } from './terminalRuntime.js';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function liveWireId(threadId: string, slotId: string): string | null {
  const session = terminalOwner.snapshot(threadId, slotId);
  return session?.state === 'live' ? session.wireId : null;
}

function whenTerminalLive(threadId: string, slotId: string): Promise<string | null> {
  const immediate = liveWireId(threadId, slotId);
  if (immediate) return Promise.resolve(immediate);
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

export async function sendTerminalPrompt(
  threadId: string,
  slotId: string,
  agentName: string,
  text: string,
): Promise<void> {
  const keystrokes = terminalPromptKeystrokes(text);
  if (!keystrokes) return;
  await deliverTerminalPrompt(threadId, slotId, agentName, (wireId) => ptyWrite(wireId, keystrokes));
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
): Promise<void> {
  const stopped = new Error(`${agentName} stopped before it received that message.`);
  const wireId = await whenTerminalLive(threadId, slotId);
  if (!wireId) throw new Error(`${agentName} isn't running yet. Start it, then send this again.`);
  const readiness = await whenReadyForInput(threadId, slotId, wireId);
  if (readiness === 'gone') throw stopped;
  if (readiness === 'silent') throw new Error(`${agentName} hasn't finished starting. Send this again in a moment.`);
  const bytesBefore = terminalOwner.outputProgress(threadId, slotId)?.bytes ?? 0;
  await write(wireId);
  const echo = await whenEchoed(threadId, slotId, wireId, bytesBefore);
  if (echo === 'gone') throw stopped;
  if (echo === 'silent') throw new Error(`${agentName} didn't take that message. Try sending it again.`);
  await delay(PROMPT_SUBMIT_DELAY_MS);
  if (liveWireId(threadId, slotId) !== wireId) throw stopped;
  await ptyWrite(wireId, TERMINAL_SUBMIT_KEY);
}
