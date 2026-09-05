/**
 * Identity for events a vendor protocol does not name.
 *
 * The ledger deduplicates transcript events on `(conversation, eventId)` for the
 * whole life of a conversation. Some events have no native identity to borrow -
 * a phase change, a synthetic turn marker, a host-side error - so a pack numbers
 * them from a counter on its session object.
 *
 * That counter restarts at zero every time a pack opens the session, which
 * happens again on every resume and on every app start. Without a per-open
 * epoch, the second run of a conversation re-issues `task:1` and
 * `phase-working:2`, the ledger recognises ids it has already stored, and it
 * drops the new events as replays. The visible result was a conversation that
 * answered normally but never reported that it was working, and a turn that
 * stayed open in the transcript forever.
 *
 * One short random token per opened session makes those ids unique across runs
 * while keeping them stable within a run, so a genuinely redelivered event still
 * deduplicates. Events that carry a real vendor id must keep using it: only
 * counter-numbered ids need this.
 */

import { randomUUID } from 'node:crypto';

/** A short token identifying one opened adapter session. */
export function newEventEpoch(): string {
  return randomUUID().slice(0, 8);
}
