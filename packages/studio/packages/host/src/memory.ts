import { setInterval, clearInterval } from "node:timers";
import type { HostRuntime } from "./runtime";
import type { HostEvent } from "./session";
export function monitorMemory(
  runtime: HostRuntime,
  emit: (event: HostEvent) => void,
  intervalMs = 30000,
) {
  const timer = setInterval(() => {
    const memory = process.memoryUsage();
    const usedMb = Math.ceil(memory.rss / 1024 / 1024);
    emit({
      t: "evt",
      name: "heap",
      data: {
        usedMb,
        rssMb: usedMb,
        externalMb: Math.ceil(memory.external / 1024 / 1024),
      },
    });
    void runtime
      .unloadIdle(usedMb > 2048 ? Date.now() + 10 * 60 * 1000 : Date.now())
      .catch(() => undefined);
  }, intervalMs);
  return () => clearInterval(timer);
}
