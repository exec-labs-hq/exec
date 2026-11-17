import { constants, promises as fs, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { HostError } from "./errors";
import {
  assertFile,
  invalidExchange,
  pinDirectories,
  removeAdmitted,
  sameFile,
  type Directory,
} from "./exchange-identity";
import { MAX_EXCHANGE_BYTES } from "./media-limits";

const UUID_FILE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_BYTES = MAX_EXCHANGE_BYTES;

export async function consumeExchange<T>(
  dir: string,
  file: string,
  expectedBytes: number | undefined,
  decode: (bytes: Buffer) => T,
  assertLive: () => void,
): Promise<T> {
  if (!UUID_FILE.test(file)) throw invalidExchange();
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  let admitted: BigIntStats | undefined;
  let chain: Directory[] = [];
  let failure: unknown;
  const target = join(dir, file);
  try {
    assertLive();
    chain = await pinDirectories(dir);
    const expected = await fs.lstat(target, { bigint: true });
    if (!expected.isFile() || expected.isSymbolicLink())
      throw invalidExchange();
    handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = await handle.stat({ bigint: true });
    if (!sameFile(opened, expected)) throw invalidExchange();
    admitted = opened;
    await assertFile(target, opened, chain);
    // Malformed markers admit cleanup ownership only, without reading or allocating.
    if (
      expectedBytes === undefined ||
      !Number.isSafeInteger(expectedBytes) ||
      expectedBytes < 1 ||
      expectedBytes > MAX_BYTES ||
      opened.size !== BigInt(expectedBytes)
    )
      throw invalidExchange();
    assertLive();
    const buffer = Buffer.allocUnsafe(expectedBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      assertLive();
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (
      length !== expectedBytes ||
      !sameFile(await handle.stat({ bigint: true }), opened)
    )
      throw invalidExchange();
    await assertFile(target, opened, chain);
    assertLive();
    const value = decode(buffer.subarray(0, length));
    if (!sameFile(await handle.stat({ bigint: true }), opened))
      throw invalidExchange();
    await assertFile(target, opened, chain);
    assertLive();
    return value;
  } catch (error) {
    failure = error instanceof HostError ? error : invalidExchange();
    throw failure;
  } finally {
    let closeFailed = false;
    try {
      await handle?.close();
    } catch {
      closeFailed = true;
    }
    if (admitted)
      await removeAdmitted(target, admitted, chain).catch(() => undefined);
    if (closeFailed && failure === undefined) throw invalidExchange();
  }
}
