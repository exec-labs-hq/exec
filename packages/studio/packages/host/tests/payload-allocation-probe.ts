import { vi } from "vitest";

/**
 * Records the sizes passed to `Buffer.allocUnsafe` by the exchange reader (`checked-exchange`).
 * `Buffer` is shared by the whole thread, so a bare spy also counts allocations made by Node
 * internals and the test runner under load. Those say nothing about whether the reader
 * allocated a payload buffer, so only calls made from the reader itself are recorded.
 * The spy always calls through, and each suite's `vi.restoreAllMocks()` removes it.
 */
export function probePayloadAllocations(): readonly number[] {
  const real = Buffer.allocUnsafe.bind(Buffer);
  const sizes: number[] = [];
  vi.spyOn(Buffer, "allocUnsafe").mockImplementation((size: number) => {
    if (new Error().stack?.includes("checked-exchange")) sizes.push(size);
    return real(size);
  });
  return sizes;
}
