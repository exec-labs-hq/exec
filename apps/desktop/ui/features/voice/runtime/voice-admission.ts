/**
 * Turns one spoken request into a conversation that is ready to receive it.
 *
 * Why: the voice has no composer, so this is where a request is given a home. Tasks creates or
 * continues a Personal task; Project creates or continues a coding chat in the open project. The
 * conversation is prepared first and the text is sent second, so the turn can be watched from its
 * very first event. Whatever cannot be done becomes one plain sentence the voice can say.
 * How it fits: `useVoiceTranscriptDelivery` calls `runAdmittedTurn`; `useVoiceAdmission` supplies the
 * ports from the Console's own session runtime, so voice never opens a second way into a chat.
 */

import type { SessionTargetRequest } from '../../conversations/session-target-public.js';
import { hasIntelligentUi, withoutViews } from '../../intelligent-ui/public.js';
import {
  NO_AGENT_READY,
  noWorktreeSentence,
  resolveProjectAgent,
  type ProjectOption,
  unreadyAgentSentence,
  type AgentChoice,
  type ReadyAgent,
  type VoiceDestination,
} from '../model/destination.js';
import { withBrief } from '../model/brief.js';
import { runDelegatedTurn, type Report } from './delegated-turn.js';
import { holdWhileTeaching, LESSON_OPEN_WAIT_MS, waitForLessonOpen, type TeachingPort } from './teaching-hold.js';
import { admitTerminalVoiceRequest, type TerminalVoicePorts } from './terminal-voice-admission.js';
import { VoiceRefusal, type VoiceAdmission } from './voice-admission-contract.js';
export { VoiceRefusal, type VoiceAdmission } from './voice-admission-contract.js';

interface SessionReady {
  binding: { sessionId: string };
}

export const COULDNT_START = "I couldn't send that to the agent.";
export const TASKS_LOADING = 'Tasks are still loading. Try again in a moment.';
export const NO_PROJECT_OPEN = 'Open a project first, or ask me to use Tasks.';

type Send<Ready> = (text: string, pasted: readonly { text: string }[], display: string, ready: Ready) => Promise<void>;

export interface TasksPorts<Ready extends SessionReady> {
  scopeId: string | null;
  /** The Task on screen. It is continued rather than starting another. */
  openTask: { conversationId: string; agent: AgentChoice } | null;
  /** The agent Home would use for a new Task. */
  homeAgent: AgentChoice | null;
  ensure: (scopeId: string | null, request: SessionTargetRequest, reuseOpen: boolean) => Promise<Ready>;
  submit: Send<Ready>;
}

export interface ProjectPorts<Ready extends SessionReady> {
  repositoryId: string;
  /** The chat open in the project. `conversationId` is null for a new chat with no session yet. */
  openChat: { conversationId: string | null; agent: AgentChoice | null } | null;
  /** Chosen on the call. */
  pick: AgentChoice | null;
  loadSaved: () => Promise<AgentChoice | null>;
  ensure: (request: SessionTargetRequest) => Promise<Ready>;
  submit: Send<Ready>;
}

/** Sending work to a project that is not the one open on screen. */
export interface OtherProjectPorts<Ready extends SessionReady> {
  projects: readonly ProjectOption[];
  /** Chosen on the call. */
  pick: AgentChoice | null;
  loadSaved: (repositoryId: string) => Promise<AgentChoice | null>;
  /** A new chat in `threadId`. It is added to the tabs but the person's view does not change. */
  start: (threadId: string, agent: AgentChoice) => Promise<Ready>;
  submit: Send<Ready>;
}

export interface AdmissionContext<Ready extends SessionReady> {
  terminal?: TerminalVoicePorts;
  destination: VoiceDestination;
  ready: readonly ReadyAgent[];
  last: AgentChoice | null;
  tasks: TasksPorts<Ready>;
  /** Null when no project is open. */
  project: ProjectPorts<Ready> | null;
  /** Null when there is nowhere else to send work. */
  other: OtherProjectPorts<Ready> | null;
}

/** The agent to use, or a refusal the voice can say. A chosen agent that is not ready is never replaced. */
function agentOrRefuse(
  resolution: ReturnType<typeof resolveProjectAgent>,
  displayName: (harnessId: string) => string,
): AgentChoice {
  if (resolution.kind === 'agent') return resolution.agent;
  throw new VoiceRefusal(resolution.kind === 'unready'
    ? unreadyAgentSentence(displayName(resolution.harnessId))
    : NO_AGENT_READY);
}

/** Prepares the conversation that will receive `text`. Rejects with a `VoiceRefusal` or an error. */
export async function admitVoiceRequest<Ready extends SessionReady>(
  context: AdmissionContext<Ready>,
  text: string,
  displayName: (harnessId: string) => string,
): Promise<VoiceAdmission> {
  if (context.terminal?.choice?.kind === 'terminal') return admitTerminalVoiceRequest(context.terminal, context.destination, text);
  const { destination, ready, last } = context;
  const selected = destination.kind === 'tasks' ? context.tasks.openTask?.agent ?? context.tasks.homeAgent
    : destination.repositoryId === context.project?.repositoryId ? context.project.pick ?? context.project.openChat?.agent : context.other?.pick;
  if (selected?.kind === 'terminal') throw new VoiceRefusal('The selected terminal agent is unavailable. Choose it again on the call.');
  if (destination.kind === 'tasks') {
    const { tasks } = context;
    if (tasks.scopeId === null) throw new VoiceRefusal(TASKS_LOADING);
    const open = tasks.openTask;
    let request: SessionTargetRequest;
    if (open) {
      request = { conversationId: open.conversationId, ...open.agent };
    } else {
      const agent = agentOrRefuse(
        resolveProjectAgent({ pick: tasks.homeAgent, openChat: null, saved: null, last, ready }),
        displayName,
      );
      request = { conversationId: null, ...agent };
    }
    const prepared = await tasks.ensure(tasks.scopeId, request, open !== null);
    return {
      sessionId: prepared.binding.sessionId,
      // The agent is told the request was spoken; the chat shows only the person's words.
      submit: () => tasks.submit(withBrief(text), [], text, prepared),
    };
  }

  const { project } = context;
  if (destination.repositoryId !== project?.repositoryId) {
    return admitElsewhere(context, text, displayName);
  }
  // Equal ids mean the open project, so its ports exist; this narrows the type for what follows.
  if (!project) throw new VoiceRefusal(NO_PROJECT_OPEN);
  // The saved agent only matters when nothing more specific names one, so skip the read otherwise.
  const saved = project.pick || project.openChat?.agent ? null : await project.loadSaved();
  const agent = agentOrRefuse(
    resolveProjectAgent({ pick: project.pick, openChat: project.openChat?.agent ?? null, saved, last, ready }),
    displayName,
  );
  // The open chat is offered as the target and the session rules decide: the same agent and model
  // continue it, and a different one starts a new chat, exactly as when the person changes agent.
  const prepared = await project.ensure({
    conversationId: project.openChat?.conversationId ?? null,
    ...agent,
  });
  return {
    sessionId: prepared.binding.sessionId,
    submit: () => project.submit(withBrief(text), [], text, prepared),
  };
}

/** A request for a project that is not open: a new chat in its most recent worktree. */
async function admitElsewhere<Ready extends SessionReady>(
  context: AdmissionContext<Ready>,
  text: string,
  displayName: (harnessId: string) => string,
): Promise<VoiceAdmission> {
  const { destination, ready, last, other } = context;
  if (destination.kind !== 'project' || !other) throw new VoiceRefusal(NO_PROJECT_OPEN);
  const target = other.projects.find((option) => option.repositoryId === destination.repositoryId);
  if (!target) throw new VoiceRefusal(NO_PROJECT_OPEN);
  if (target.threadId === null) throw new VoiceRefusal(noWorktreeSentence(target.repositoryName));
  const saved = other.pick ? null : await other.loadSaved(target.repositoryId);
  const agent = agentOrRefuse(
    resolveProjectAgent({ pick: other.pick, openChat: null, saved, last, ready }),
    displayName,
  );
  const prepared = await other.start(target.threadId, agent);
  return {
    sessionId: prepared.binding.sessionId,
    submit: () => other.submit(withBrief(text), [], text, prepared),
  };
}

/** The longest one request may hold the others back, if its text is never sent. */
export const ADMISSION_HOLD_MS = 30_000;

/**
 * Runs admissions one at a time, from preparing the conversation until its text has been sent.
 *
 * Why: two requests spoken back to back would otherwise prepare their conversations together and
 * can land in the same new Task. The turn itself is not held, only the short hand-over. The hold
 * is released when the text has been sent or failed, when preparing fails, and in any case after
 * `holdMs`, so a request that is never sent cannot block the ones behind it.
 */
export function inOrder(
  admit: (text: string) => Promise<VoiceAdmission>,
  holdMs: number = ADMISSION_HOLD_MS,
): (text: string) => Promise<VoiceAdmission> {
  let tail: Promise<void> = Promise.resolve();
  return async (text) => {
    const before = tail;
    let release: () => void = () => undefined;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await before;
    const timer = setTimeout(release, holdMs);
    const done = (): void => { clearTimeout(timer); release(); };
    try {
      const admission = await admit(text);
      return {
        ...admission,
        submit: () => admission.submit().finally(done),
      };
    } catch (reason) {
      done();
      throw reason;
    }
  };
}

export interface AdmittedTurn {
  admit: () => Promise<VoiceAdmission>;
  report: Report;
  /** When present, a lesson written in reply is spoken, and reports wait for it to be heard. */
  teaching?: TeachingPort;
  /** The agent began writing a lesson in this conversation, so the person should be shown it. */
  onLesson?: (conversationId: string) => void | Promise<unknown>;
  openWaitMs?: number;
}

/** Said when a reply was all picture: the views cannot be read aloud, but the person can be pointed to them. */
export const ON_SCREEN = "It's on your screen.";

/** Reports that can be said: the interactive views in a result are for the screen, so only its words are spoken. */
const speakable = (report: Report): Report => (kind, text) => (
  report(kind, kind === 'done' && hasIntelligentUi(text) ? withoutViews(text) || ON_SCREEN : text)
);

/** Prepares the conversation, then follows the turn. A request that cannot start is said plainly. */
export async function runAdmittedTurn({ admit, report, teaching, onLesson, openWaitMs = LESSON_OPEN_WAIT_MS }: AdmittedTurn): Promise<void> {
  let admission: VoiceAdmission;
  try {
    admission = await admit();
  } catch (reason) {
    report('failed', reason instanceof VoiceRefusal ? reason.message : COULDNT_START);
    return;
  }
  if (admission.kind === 'terminal') {
    try {
      await admission.submit();
      report('done', admission.message);
    } catch (reason) {
      report('failed', reason instanceof VoiceRefusal ? reason.message : COULDNT_START);
    }
    return;
  }
  const { sessionId, submit } = admission;
  const said = speakable(report);
  let lessonOpen: Promise<void> | null = null;
  const openLesson = onLesson ? () => { lessonOpen ??= waitForLessonOpen(() => onLesson(sessionId), openWaitMs); } : undefined;
  if (!teaching) {
    await runDelegatedTurn({ sessionId, submit, report: said, onLesson: openLesson });
    return;
  }
  const requestId = crypto.randomUUID();
  let authoredTurnId: string | null = null;
  // If a lesson cannot be set up the request still runs, as plain work.
  const granted = await teaching.begin(sessionId, requestId).then(() => true, () => false);
  let lessonExpected = false;
  const lesson = onLesson
    ? () => {
        if (!lessonExpected) {
          lessonExpected = true;
          if (granted) teaching.expectLesson?.(sessionId, requestId);
        }
        openLesson?.();
      }
    : undefined;
  const held = holdWhileTeaching(
    said,
    { settled: async (id) => { if (lessonOpen) await lessonOpen; await teaching.settled(id); } },
    sessionId,
  );
  const onTurn = (turnId: string): void => {
    authoredTurnId = turnId;
    if (granted) teaching.allowTurn?.(sessionId, requestId, turnId);
  };
  const turnReport: Report = (kind, text) => {
    // The turn is over, so no scene is still to come: let this turn's lesson wind up without revoking other requests.
    if ((kind === 'done' || kind === 'failed') && authoredTurnId !== null) {
      teaching.closeTurn?.(sessionId, authoredTurnId);
    }
    held.report(kind, text);
  };
  try {
    await runDelegatedTurn({
      sessionId,
      submit,
      report: granted ? turnReport : said,
      onLesson: lesson,
      onTurn: granted ? onTurn : undefined,
    });
  } finally {
    if (lessonOpen) await lessonOpen;
    await held.flush();
    if (granted) await teaching.finish(sessionId, requestId).catch(() => undefined);
  }
}
