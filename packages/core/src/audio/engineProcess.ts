/**
 * The slice of a child process the audio client uses. `ChildProcess` satisfies
 * it structurally; tests inject a fake so no real binary is required.
 */
export interface EngineChildLike {
  stdin: {
    write(data: Buffer): boolean;
    once?(event: 'drain', listener: () => void): void;
    removeListener?(event: 'drain', listener: () => void): void;
  } | null;
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): void } | null;
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  kill(signal?: NodeJS.Signals): boolean;
  pid?: number;
}

/** Factory for the engine process - injected in tests, node spawn in production. */
export type EngineSpawnFn = (command: string, args: readonly string[]) => EngineChildLike;
