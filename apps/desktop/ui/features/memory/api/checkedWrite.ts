import { invokeFinite } from '../../../platform/tauri/client.js';

export class MemoryWriteConflict extends Error {
  readonly code = 'conflict';
  constructor() {
    super('This memory changed. Your draft is kept. Read it again before saving.');
  }
}

/** Keep conflict recovery specific while host diagnostics remain private. */
export async function checkedMemoryWrite<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invokeFinite<T>(command, args);
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'conflict') {
      throw new MemoryWriteConflict();
    }
    throw cause;
  }
}
