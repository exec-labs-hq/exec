export function createOwnedDirectory(prefix: string): Promise<string>;
export function directoryOwner(dir: string): Promise<string | null>;
export function isOwnedDirectory(dir: string, expectedToken?: string): Promise<boolean>;
export function removeOwnedDirectory(dir: string, expectedToken?: string): Promise<void>;
export function removeOwnedDirectorySync(dir: string, expectedToken: string): void;
