export function withBuildLock<T>(path: string, work: () => Promise<T>): Promise<T>;
export function spawnLocked(path: string, executable: string, arguments_: string[], options: import('node:child_process').SpawnOptions): Promise<import('node:child_process').ChildProcess>;
