/**
 * The host's only way to report a problem to the app log.
 *
 * Stderr also carries the engine's console output, which can include provider
 * text, so the native parent discards stderr except for lines written here.
 * Callers pass a fixed message and component name - never user or provider
 * text. The parent drops any line that is not exactly this shape.
 */
function write(level: "warn" | "error", component: string, message: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      process.stderr.write(`EXEC_LOG ${JSON.stringify({ level, component, message })}\n`, () => resolve());
    } catch {
      resolve();
    }
  });
}

export const flushStderr = (): Promise<void> =>
  new Promise((resolve) => {
    try {
      process.stderr.write("", () => resolve());
    } catch {
      resolve();
    }
  });

export const logWarn = (component: string, message: string): Promise<void> => write("warn", component, message);
export const logError = (component: string, message: string): Promise<void> => write("error", component, message);
