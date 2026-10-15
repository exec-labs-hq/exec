// One ready event starts at most one recovery, including delayed or superseded opens.
// Callback ports use real asynchronous completion; the iteration guard turns
// an accidental recovery loop into a finite assertion failure.
import { expect, test } from "vitest";
import { createHostRecovery } from "../runtime/host-recovery.js";

const turns = async (count = 20) => { for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); };
function harness(options: { progress: boolean; pending?: () => Promise<void> | null }) {
  let calls = 0;
  let recovered = false;
  const ports = {
    isLive: () => true,
    canRecover: () => calls < 20 && !recovered,
    pendingOpen: options.pending ?? (() => null),
    recover: async () => { calls++; if (options.progress) recovered = true; },
  };
  return { ports, calls: () => calls };
}

test("a ready whose recovery makes no progress runs recover once, not in a loop", async () => {
  const h = harness({ progress: false });
  const recovery = createHostRecovery(h.ports);
  recovery.ready();
  await turns();
  expect(h.calls()).toBe(1);                                    // first candidate: 20 (guard ended the spin)
});

test("control: duplicate readies merge into one recovery", async () => {
  const h = harness({ progress: true });
  const recovery = createHostRecovery(h.ports);
  recovery.ready(); recovery.ready(); recovery.ready();
  await turns();
  expect(h.calls()).toBe(1);
});

test("control: a ready during an old in-flight open waits for that exact flight, then recovers once", async () => {
  let release!: () => void;
  const flight = new Promise<void>((resolve) => { release = resolve; });
  let settled = false;
  void flight.then(() => { settled = true; });
  const h = harness({ progress: true, pending: () => (settled ? null : flight) });
  const recovery = createHostRecovery(h.ports);
  recovery.ready(); recovery.ready();
  await turns();
  expect(h.calls()).toBe(0);                                    // still waiting for the old flight
  release();
  await turns();
  expect(h.calls()).toBe(1);
});

test("control: fence before the old flight settles prevents any recovery", async () => {
  let release!: () => void;
  const flight = new Promise<void>((resolve) => { release = resolve; });
  const h = harness({ progress: true, pending: () => flight });
  const recovery = createHostRecovery(h.ports);
  recovery.ready();
  recovery.fence();
  release();
  await turns();
  expect(h.calls()).toBe(0);
});

test("control: a new loss clears a pending ready; a later ready recovers", async () => {
  let release!: () => void;
  const flight = new Promise<void>((resolve) => { release = resolve; });
  let settled = false;
  void flight.then(() => { settled = true; });
  const h = harness({ progress: true, pending: () => (settled ? null : flight) });
  const recovery = createHostRecovery(h.ports);
  recovery.ready();
  recovery.lost();
  release();
  await turns();
  expect(h.calls()).toBe(0);
  recovery.ready();
  await turns();
  expect(h.calls()).toBe(1);
});
