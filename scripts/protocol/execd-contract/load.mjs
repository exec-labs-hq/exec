//! Load and shape-validate the authored execd contracts.
//!
//! The contracts are the single source of truth. Loading fails loudly on any
//! malformed entry so a bad contract can never silently produce bad artifacts.

import { readFile } from 'node:fs/promises';

import { paths } from './paths.mjs';

const SCOPES = new Set(['core', 'shell']);
const LANES = new Set(['unary', 'stream', 'shell']);
const DELIVERIES = new Set(['durable-state', 'owner-stream', 'lossy-telemetry']);
const EVENT_SCOPES = new Set(['principal', 'owner']);

/** The area a parked operation belongs to; the daemon must never serve it. */
export const PARKED_AREAS = new Set(['memory']);

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function validateOperations(operations) {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error('operations contract must be a non-empty array');
  }
  const seen = new Set();
  for (const op of operations) {
    if (!op.name || seen.has(op.name)) throw new Error(`duplicate or unnamed operation: ${op.name}`);
    seen.add(op.name);
    if (!SCOPES.has(op.scope)) throw new Error(`${op.name}: invalid scope ${op.scope}`);
    if (!LANES.has(op.lane)) throw new Error(`${op.name}: invalid lane ${op.lane}`);
    if (!op.area) throw new Error(`${op.name}: missing area`);
    // Scope and lane must agree: a shell op is a shell lane, and only a core op
    // is a wire lane. This keeps the router's routing rule and the contract in
    // lockstep.
    if (op.scope === 'shell' && op.lane !== 'shell') throw new Error(`${op.name}: shell op must have shell lane`);
    if (op.scope === 'core' && op.lane === 'shell') throw new Error(`${op.name}: core op cannot have shell lane`);
  }
}

function validateEvents(events) {
  if (!Array.isArray(events) || events.length === 0) {
    throw new Error('events contract must be a non-empty array');
  }
  const seen = new Set();
  for (const event of events) {
    if (!event.event || seen.has(event.event)) throw new Error(`duplicate or unnamed event: ${event.event}`);
    seen.add(event.event);
    if (!DELIVERIES.has(event.delivery)) throw new Error(`${event.event}: invalid delivery ${event.delivery}`);
    if (!EVENT_SCOPES.has(event.scope)) throw new Error(`${event.event}: invalid scope ${event.scope}`);
  }
}

/** Loads both contracts, validated. Operations are returned sorted by name so
 * every derived artifact is deterministic; events keep their authored order,
 * which is significant for the manifest. */
export async function loadContracts() {
  const [operationsDoc, eventsDoc] = await Promise.all([
    readJson(paths.operationsContract),
    readJson(paths.eventsContract),
  ]);
  validateOperations(operationsDoc.operations);
  validateEvents(eventsDoc.events);
  const operations = [...operationsDoc.operations].sort((a, b) => a.name.localeCompare(b.name));
  return { operations, events: eventsDoc.events };
}
