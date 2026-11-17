import { constants, promises as fs, type BigIntStats } from "node:fs";
import { join } from "node:path";
import {
  assertFile,
  invalidExchange,
  pinDirectories,
  removeAdmitted,
  type Directory,
} from "./exchange-identity";
import { MAX_EXCHANGE_BYTES } from "./media-limits";

const UUID_FILE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export async function publishExchange(
  dir: string,
  file: string,
  bytes: Buffer,
): Promise<string> {
  if (
    !UUID_FILE.test(file) ||
    bytes.length < 1 ||
    bytes.length > MAX_EXCHANGE_BYTES
  )
    throw invalidExchange();
  const target = join(dir, file);
  let chain: Directory[] = [];
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  let admitted: BigIntStats | undefined;
  try {
    chain = await pinDirectories(dir);
    handle = await fs.open(
      target,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    admitted = await handle.stat({ bigint: true });
    if (!admitted.isFile()) throw invalidExchange();
    await assertFile(target, admitted, chain);
    await handle.writeFile(bytes);
    await handle.sync();
    const finished = await handle.stat({ bigint: true });
    if (
      !finished.isFile() ||
      finished.dev !== admitted.dev ||
      finished.ino !== admitted.ino ||
      finished.size !== BigInt(bytes.length)
    )
      throw invalidExchange();
    await assertFile(target, finished, chain);
    await handle.close();
    handle = undefined;
    await assertFile(target, finished, chain);
    return target;
  } catch (error) {
    // Descriptor ownership survives write/close errors; paths never grant cleanup.
    try {
      await handle?.close();
    } catch {
      // Preserve the original failure while still checking the owned inode.
    }
    if (admitted)
      await removeAdmitted(target, admitted, chain).catch(() => undefined);
    throw error;
  }
}
