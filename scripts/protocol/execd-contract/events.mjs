//! Derive the event artifacts from the authored events contract.
//!
//! The events contract is already the de-duplicated, order-significant protocol
//! event list, so rendering is a direct projection. The manifest rendering is
//! byte-for-byte the historical format so no event type drifts.

import { GENERATED_HEADER } from './paths.mjs';

/** The TypeScript event manifest and the CoreEventName union. */
export function renderEventManifest(events) {
  const entries = events.map(
    (event) => `  { event: ${JSON.stringify(event.event)}, delivery: '${event.delivery}', scope: '${event.scope}' },`,
  );
  return [
    GENERATED_HEADER,
    'export const CORE_EVENT_MANIFEST = [',
    ...entries,
    '] as const;',
    '',
    "export type CoreEventName = (typeof CORE_EVENT_MANIFEST)[number]['event'];",
    '',
  ].join('\n');
}

/** The JSON event inventory: the protocol event contract plus its count. */
export function renderEventInventory(events) {
  const inventory = {
    schema_version: 1,
    protocol_event_count: events.length,
    events: events.map((event) => ({
      event: event.event,
      delivery: event.delivery,
      scope: event.scope,
    })),
  };
  return `${JSON.stringify(inventory, null, 2)}\n`;
}
