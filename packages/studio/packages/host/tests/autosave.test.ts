import { expect, it } from "vitest";
import { Autosave } from "../src/autosave";

it("serializes simultaneous flush callers after a pending save", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0,
    active = 0,
    maximum = 0;
  const autosave = new Autosave(
    async () => {
      calls++;
      active++;
      maximum = Math.max(maximum, active);
      if (calls === 1) await gate;
      else await Promise.resolve();
      active--;
    },
    () => undefined,
  );
  autosave.changed();
  const first = autosave.flush();
  await Promise.resolve();
  autosave.changed();
  const second = autosave.flush();
  const third = autosave.flush();
  release();
  await Promise.all([first, second, third]);
  autosave.stop();
  expect(maximum).toBe(1);
  expect(calls).toBe(2);
});
