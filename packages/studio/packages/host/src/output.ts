import type { Writable } from "node:stream";

export async function writeOutput(
  output: Writable,
  text: string,
): Promise<void> {
  if (output.write(text)) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => settle(new Error("Canvas output timed out")),
      5000,
    );
    const drained = () => settle();
    const failed = (error: Error) => settle(error);
    function settle(error?: Error) {
      clearTimeout(timer);
      output.removeListener("drain", drained);
      output.removeListener("error", failed);
      if (error) reject(error);
      else resolve();
    }
    output.on("drain", drained);
    output.on("error", failed);
  });
}
