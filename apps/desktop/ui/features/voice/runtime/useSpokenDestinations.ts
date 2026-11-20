import { useEffect, useRef, type MutableRefObject } from 'react';

import { harnessPersonalDestinationPage, harnessPersonalIdentityGet } from '../../../platform/tauri/harness/personal-identity.js';
import { voiceToolResult } from '../../../platform/tauri/voice.js';
import { spokenDestination } from '../model/spoken-destination.js';
import { moveTo, runVoiceTool, type VoiceToolContext } from '../model/voice-tools.js';

interface Options {
  accountId?: string | null;
  selectionRevision?: number;
  callLive?: boolean;
  prepareContext?: (name: string, args: Record<string, unknown>) => VoiceToolContext | Promise<VoiceToolContext>;
}
const FAILED = { ok: false, error: "Couldn't read destinations. Choose one on the call or try again." };
const STALE = { ok: false, error: 'The destination changed while checking. Ask again to choose a destination.' };
const BUSY = { ok: false, error: 'This call has made too many destination requests. Start a new call to continue.' };

/** Async native lookups stay outside the pure tool reducer and never commit an obsolete selection. */
export function useSpokenDestinations(context: MutableRefObject<VoiceToolContext>, options: Options): (call: {callId: string; name: string; arguments: string}) => boolean {
  const latest = useRef(options);
  latest.current = options;
  const owner = useRef({ account: options.accountId, active: options.callLive, live: true,
    calls: new Map<string, Promise<Record<string, unknown>>>(), pending: 0, sequence: 0 });
  if (owner.current.account !== options.accountId || owner.current.active !== options.callLive) {
    owner.current.live = false;
    owner.current = { account: options.accountId, active: options.callLive, live: true, calls: new Map(), pending: 0, sequence: 0 };
  }
  useEffect(() => {
    const started = owner.current;
    started.live = true;
    return () => { started.live = false; started.calls.clear(); };
  }, [options.accountId, options.callLive]);
  return ({callId, name, arguments: raw}) => {
    if (name !== 'switch_destination' && name !== 'list_options') return false;
    const started = owner.current;
    if (!started.live || options.callLive === false) return true;
    const {calls} = started;
    const answer = (output: Record<string, unknown>): void => {
      if (started.live) void voiceToolResult(callId, output).catch(() => undefined);
    };
    if (options.accountId === null) { answer(FAILED); return true; }
    const previous = calls.get(callId);
    if (previous) { void previous.then(answer); return true; }
    if (calls.size >= 128 || started.pending >= 8) { answer(BUSY); return true; }
    const account = options.accountId;
    const revision = latest.current.selectionRevision;
    const destination = context.current.destination;
    const sequence = name === 'switch_destination' ? ++started.sequence : started.sequence;
    const current = (): boolean => started.live && sequence === started.sequence && account === latest.current.accountId
      && revision === latest.current.selectionRevision && context.current.destination === destination;
    const args = parse(raw);
    started.pending += 1;
    const outcome = (async (): Promise<Record<string, unknown>> => {
      if (name === 'list_options') {
        const [prepared, page, selected] = await Promise.all([
          latest.current.prepareContext ? latest.current.prepareContext(name, args) : Promise.resolve(context.current),
          harnessPersonalDestinationPage({ limit: 16 }),
          destination.kind === 'tasks' && destination.conversationId ? harnessPersonalIdentityGet(destination.conversationId) : Promise.resolve(null),
        ]);
        if (!current()) return STALE;
        return { ...runVoiceTool(name, args, prepared), ...(selected?.ok ? {workGoesTo: selected.identity.title} : {}), bots: page.items.map(bot => bot.title), moreBots: page.nextCursor !== null };
      }
      const result = await spokenDestination(args, context.current.projects, harnessPersonalDestinationPage);
      if (!current()) return STALE;
      if (result.destination) moveTo(context.current, result.destination);
      return result.output;
    })().catch(() => FAILED).finally(() => { started.pending -= 1; });
    calls.set(callId, outcome);
    void outcome.then(answer);
    return true;
  };
}

function parse(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
