import { promises as fs, type BigIntStats } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { HostError } from "./errors";

export type Directory = { path: string; dev: bigint; ino: bigint };
export const invalidExchange = () =>
  new HostError("invalid_arguments", "Canvas file exchange is invalid.");

export async function pinDirectories(dir: string): Promise<Directory[]> {
  if (!isAbsolute(dir) || dir.includes("\0")) throw invalidExchange();
  const paths: string[] = [sep];
  let current: string = sep;
  for (const part of resolve(dir).split(sep).filter(Boolean)) {
    current = join(current, part);
    paths.push(current);
  }
  const chain: Directory[] = [];
  for (const path of paths) {
    const stat = await fs.lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw invalidExchange();
    chain.push({ path, dev: stat.dev, ino: stat.ino });
  }
  return chain;
}

export async function assertDirectories(
  chain: readonly Directory[],
): Promise<void> {
  for (const expected of chain) {
    const stat = await fs.lstat(expected.path, { bigint: true });
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.dev !== expected.dev ||
      stat.ino !== expected.ino
    )
      throw invalidExchange();
  }
}

export function sameFile(actual: BigIntStats, expected: BigIntStats): boolean {
  return (
    actual.isFile() &&
    !actual.isSymbolicLink() &&
    actual.dev === expected.dev &&
    actual.ino === expected.ino &&
    actual.size === expected.size &&
    actual.mtimeNs === expected.mtimeNs &&
    actual.ctimeNs === expected.ctimeNs
  );
}

export async function assertFile(
  target: string,
  expected: BigIntStats,
  chain: readonly Directory[],
): Promise<void> {
  await assertDirectories(chain);
  if (!sameFile(await fs.lstat(target, { bigint: true }), expected))
    throw invalidExchange();
}

export async function removeAdmitted(
  target: string,
  admitted: BigIntStats,
  chain: readonly Directory[],
): Promise<void> {
  // A changed inode or ancestor belongs to a different owner.
  await assertDirectories(chain);
  const current = await fs.lstat(target, { bigint: true });
  if (
    current.isFile() &&
    !current.isSymbolicLink() &&
    current.dev === admitted.dev &&
    current.ino === admitted.ino
  )
    await fs.unlink(target);
}
