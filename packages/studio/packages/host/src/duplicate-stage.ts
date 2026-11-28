import { constants, type Stats } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { readBytes, safePath } from "@exec-studio/project/files";
import { HostError } from "./errors";
import { copyCheckedMedia } from "./copy-checked-media";
import { logWarn } from "./log";

const MARKER = ".studio-duplicate-lease";
const sameFile = (left: Stats, right: Stats) =>
  left.dev === right.dev && left.ino === right.ino;

/** Native retains this private directory until this operation has settled. */
export class DuplicateStage {
  private constructor(
    readonly dir: string,
    private readonly token: string,
    private readonly directory: Stats,
    private readonly marker: Stats,
    private readonly assertLive: () => void,
  ) {}

  static async capture(dir: string, token: string, assertLive: () => void) {
    let directory: Stats;
    let marker: Stats;
    try {
      const markerPath = await safePath(dir, MARKER);
      directory = await lstat(dir);
      marker = await lstat(markerPath);
    } catch {
      throw new HostError("unavailable", "The canvas copy was cancelled.");
    }
    const stage = new DuplicateStage(dir, token, directory, marker, assertLive);
    await stage.check();
    if ((await readdir(dir)).some((file) => file !== MARKER))
      throw new HostError("conflict", "The canvas destination is not empty.");
    return stage;
  }

  async check() {
    this.assertLive();
    try {
      const current = await lstat(this.dir);
      const markerPath = await safePath(this.dir, MARKER);
      const marker = await lstat(markerPath);
      const token = await readBytes(this.dir, MARKER, 36);
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        !sameFile(current, this.directory) ||
        !marker.isFile() ||
        marker.isSymbolicLink() ||
        !sameFile(marker, this.marker) ||
        !token ||
        !Buffer.from(token).equals(Buffer.from(this.token, "ascii"))
      )
        throw new Error("Duplicate stage lease changed");
    } catch {
      throw new HostError("unavailable", "The canvas copy was cancelled.");
    }
    this.assertLive();
  }

  async writeMedia(file: string, bytes: Uint8Array) {
    await this.check();
    const target = await safePath(this.dir, file, true);
    const handle = await open(
      target,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o644,
    );
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      const written = await handle.stat();
      const current = await lstat(await safePath(this.dir, file));
      if (!sameFile(written, current))
        throw new Error("Duplicate image path changed");
    } finally {
      await handle.close();
    }
    await this.check();
    try {
      const directory = await open(dirname(target), constants.O_RDONLY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch {
      logWarn("canvas-copy", "Canvas copied image directory could not synchronize.");
    }
  }

  /** Streams large video/audio blobs in 1 MiB chunks with incremental SHA-1 verification (R5/R18). */
  async copyMediaStream(
    sourceDir: string,
    file: string,
    expectedBytes: number,
    expectedHash: string,
  ) {
    await copyCheckedMedia(sourceDir, this.dir, { file, bytes: expectedBytes, hash: expectedHash }, () => this.check(),
      () => new HostError("invalid_arguments", "A canvas media file is missing or changed."));
  }
}
