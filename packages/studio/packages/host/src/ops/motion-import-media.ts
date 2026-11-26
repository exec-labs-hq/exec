import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
import { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, mediaRelativePath } from "@exec-studio/project";
import { readBytes, safePath, writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import { MotionImportError } from "exec-video/motion";
import { parse } from "valibot";
import { HostError } from "../errors";
import { MAX_MEDIA_DIMENSION, MAX_MEDIA_PIXELS } from "../media-limits";
import { mediaRegisterArgs } from "../media-schema";
import type { ProjectSession } from "../session";
import { registerMedia } from "./media";

const MAX_IMPORT_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_IMPORT_AUDIO_BYTES = 64 * 1024 * 1024;
const MAX_IMPORT_FONT_BYTES = 4 * 1024 * 1024;
const MAX_IMPORT_DURATION_MS = 4 * 60 * 60 * 1000;
const FFPROBE_TIMEOUT_MS = 10_000;
const STREAM_CHUNK_BYTES = 256 * 1024;

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", aac: "audio/aac", aiff: "audio/aiff",
};
const DEMUXER: Record<string, string> = { m4a: "mov", mp3: "mp3", wav: "wav", aac: "aac", aiff: "aiff" };
const sameFile = (left: Stats, right: Stats) => left.dev === right.dev && left.ino === right.ino;
/** The file bytes no longer match the snapshot the user reviewed. */
export class StaleImportSourceError extends Error {
  constructor() { super("Files in this folder changed during import. Review the folder again."); this.name = "StaleImportSourceError"; }
}
function invalid(message: string): never { throw new MotionImportError("invalid", message); }
function unsupported(message: string): never { throw new MotionImportError("unsupported", message); }
function missing(message: string): never { throw new MotionImportError("missing", message); }
const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));
const fileExtension = (rel: string) => { const dot = rel.lastIndexOf("."); return dot > 0 ? rel.slice(dot + 1).toLowerCase() : ""; };

function checkDimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_MEDIA_DIMENSION || height > MAX_MEDIA_DIMENSION || width * height > MAX_MEDIA_PIXELS) {
    unsupported("Imported image dimensions exceed the supported limit.");
  }
  return { width, height };
}

function imageSize(bytes: Uint8Array, ext: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mismatch = () => invalid("Imported image content does not match its extension.");
  if (ext === "png") {
    if (bytes.length < 24 || ascii(bytes, 1, 3) !== "PNG" || bytes[0] !== 0x89 || ascii(bytes, 12, 4) !== "IHDR") mismatch();
    return checkDimensions(view.getUint32(16), view.getUint32(20));
  }
  if (ext === "gif") {
    const magic = ascii(bytes, 0, 6);
    if (bytes.length < 10 || (magic !== "GIF87a" && magic !== "GIF89a")) mismatch();
    return checkDimensions(view.getUint16(6, true), view.getUint16(8, true));
  }
  if (ext === "jpg" || ext === "jpeg") {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) mismatch();
    for (let offset = 2; offset + 4 <= bytes.length; ) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const marker = bytes[offset + 1]!;
      if (marker === 0xff) { offset++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) break;
      const length = view.getUint16(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (length < 8 || offset + 9 > bytes.length) break;
        return checkDimensions(view.getUint16(offset + 7), view.getUint16(offset + 5));
      }
      if (length < 2) break;
      offset += 2 + length;
    }
    return invalid("Imported JPEG has no readable dimensions.");
  }
  if (ext === "webp") {
    if (bytes.length < 30 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") mismatch();
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8X") return checkDimensions(1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)));
    if (chunk === "VP8L") {
      if (bytes[20] !== 0x2f) invalid("Imported WebP is invalid.");
      const bits = view.getUint32(21, true);
      return checkDimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    }
    if (chunk === "VP8 ") {
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) invalid("Imported WebP is invalid.");
      return checkDimensions(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    }
    return unsupported("Imported WebP variant is not supported.");
  }
  return mismatch();
}

function audioSignatureOk(bytes: Uint8Array, ext: string): boolean {
  if (bytes.length < 12) return false;
  if (ext === "mp3") return ascii(bytes, 0, 3) === "ID3" || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
  if (ext === "wav") return ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE";
  if (ext === "aiff") return ascii(bytes, 0, 4) === "FORM" && ["AIFF", "AIFC"].includes(ascii(bytes, 8, 4));
  if (ext === "m4a") return ascii(bytes, 4, 4) === "ftyp";
  return ext === "aac" && bytes[0] === 0xff && (bytes[1]! & 0xf0) === 0xf0;
}

function runAudioProbe(program: string, args: string[], timeoutMs: number): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  execFile(program, args, {
    timeout: Math.max(250, Math.min(FFPROBE_TIMEOUT_MS, timeoutMs)), maxBuffer: 256 * 1024,
    windowsHide: true, shell: false, env: { PATH: process.env.PATH ?? "", LC_ALL: "C" }, killSignal: "SIGKILL",
  }, (error, stdout) => (error ? reject(error) : resolve(String(stdout)))).stdin?.end();
  return promise;
}

function checkedDurationMs(seconds: number): number {
  const durationMs = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || durationMs < 1 || durationMs > MAX_IMPORT_DURATION_MS) unsupported("Imported audio duration exceeds the supported limit.");
  return durationMs;
}

async function audioDurationMs(projectDir: string, hash: string, ext: string, remainingMs: () => number): Promise<number> {
  const demuxer = DEMUXER[ext];
  if (!demuxer) unsupported("Imported audio type is not supported.");
  const blob = await safePath(projectDir, mediaRelativePath(hash, ext));
  const timeoutMs = remainingMs();
  if (timeoutMs <= 0) throw new HostError("timeout", "The motion import timed out.");
  if (process.platform === "darwin") {
    const info = await runAudioProbe("/usr/bin/afinfo", ["-r", blob], timeoutMs).catch((err: unknown) => {
      if (err && typeof err === "object" && "killed" in err && err.killed === true && remainingMs() <= 250) throw new HostError("timeout", "The motion import timed out.");
      return "";
    });
    const duration = /^estimated duration:\s*([0-9]+(?:\.[0-9]+)?)\s+sec$/im.exec(info)?.[1];
    if (duration === undefined || !/^Data format:\s+\d+\s+ch,\s+\d+\s+Hz/im.test(info)) return invalid("Imported audio could not be read.");
    return checkedDurationMs(Number(duration));
  }
  let parsed: { format?: { duration?: string }; streams?: { codec_type?: string }[] };
  try {
    const out = await runAudioProbe("ffprobe", [
      "-v", "error", "-protocol_whitelist", "file", "-probesize", "5000000", "-analyzeduration", "5000000",
      "-f", demuxer, ...(demuxer === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
      "-show_entries", "format=duration:stream=codec_type", "-of", "json", "-i", `file:${blob}`,
    ], timeoutMs);
    parsed = JSON.parse(out) as typeof parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return unsupported("Importing a soundtrack requires ffprobe on PATH.");
    return invalid("Imported audio could not be read.");
  }
  if (!parsed.streams?.some((stream) => stream.codec_type === "audio")) invalid("Imported audio has no audio stream.");
  return checkedDurationMs(Number(parsed.format?.duration));
}

async function readCheckedFont(sourceRoot: string, relativePath: string, checkLive: () => void) {
  checkLive();
  if (fileExtension(relativePath) !== "woff2") unsupported("Imported font file type is not supported.");
  let bytes: Uint8Array | undefined;
  try { bytes = await readBytes(sourceRoot, relativePath, MAX_IMPORT_FONT_BYTES, true); } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") missing(`Imported font file "${relativePath}" is missing.`);
    if (err instanceof Error && err.message.includes("limit")) unsupported("Imported font file exceeds the 4 MiB limit.");
    invalid("Imported font file is missing, unsafe or outside the project folder.");
  }
  if (!bytes) return missing(`Imported font file "${relativePath}" is missing.`);
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 48 || buf.toString("ascii", 0, 4) !== "wOF2" || buf.readUInt32BE(8) !== buf.length) invalid("Imported font is not a valid WOFF2 file.");
  return { bytes, hash: computeImageHash(bytes) };
}

async function scanAssetFile(
  sourceRoot: string, relativePath: string, ext: string, kind: "image" | "audio", limit: number, checkLive: () => void,
): Promise<{ srcPath: string; expected: Stats; hash: string; totalBytes: number; size?: { width: number; height: number } }> {
  checkLive();
  let srcPath: string;
  try { srcPath = await safePath(sourceRoot, relativePath); } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") missing(`Imported ${kind} file "${relativePath}" is missing.`);
    return invalid(`Imported ${kind} file is missing, unsafe or outside the project folder.`);
  }
  const expected = await lstat(srcPath).catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? undefined : Promise.reject(err)));
  if (!expected) return missing(`Imported ${kind} file "${relativePath}" is missing.`);
  if (!expected.isFile() || expected.isSymbolicLink()) invalid(`Imported ${kind} file is missing or unsafe.`);
  if (expected.size === 0) invalid(`Imported ${kind} file is empty.`);
  if (expected.size > limit) unsupported(`Imported ${kind} file exceeds the size limit.`);

  const reader = await open(srcPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let headerBytes: Uint8Array, hash: string, totalBytes = 0;
  try {
    const opened = await reader.stat();
    if (!sameFile(opened, expected) || !opened.isFile() || opened.size !== expected.size) invalid(`Imported ${kind} file changed during import.`);
    const digest = createHash("sha1");
    const chunk = Buffer.allocUnsafe(Math.min(STREAM_CHUNK_BYTES, Math.max(64 * 1024, expected.size)));
    const headerCap = kind === "image" ? Math.min(expected.size, 512 * 1024) : Math.min(expected.size, 4096);
    const headerChunks: Buffer[] = [];
    for (let headerCollected = 0; ; ) {
      checkLive();
      const { bytesRead } = await reader.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > expected.size) invalid(`Imported ${kind} file changed during import.`);
      const slice = chunk.subarray(0, bytesRead);
      digest.update(slice);
      if (headerCollected < headerCap) {
        const take = Math.min(bytesRead, headerCap - headerCollected);
        headerChunks.push(Buffer.from(slice.subarray(0, take)));
        headerCollected += take;
      }
    }
    if (totalBytes !== expected.size || !sameFile(await reader.stat(), expected)) invalid(`Imported ${kind} file changed during import.`);
    headerBytes = Buffer.concat(headerChunks);
    hash = digest.digest("hex");
  } finally { await reader.close(); }
  const size = kind === "image" ? imageSize(headerBytes, ext) : undefined;
  if (kind === "audio" && !audioSignatureOk(headerBytes, ext)) invalid("Imported audio content does not match its extension.");
  return { srcPath, expected, hash, totalBytes, ...(size ? { size } : {}) };
}

export async function validateMotionAssetFile(
  sourceRoot: string, relativePath: string, kind: "image" | "audio" | "font", checkLive: () => void = () => undefined,
): Promise<{ bytes: number; hash: string }> {
  if (kind === "font") { const f = await readCheckedFont(sourceRoot, relativePath, checkLive); return { bytes: f.bytes.length, hash: f.hash }; }
  const ext = fileExtension(relativePath);
  const allowed: readonly string[] = kind === "image" ? IMAGE_EXTENSIONS : AUDIO_EXTENSIONS;
  if (!allowed.includes(ext)) unsupported(`Imported ${kind} file type is not supported.`);
  const scanned = await scanAssetFile(sourceRoot, relativePath, ext, kind, kind === "image" ? MAX_IMPORT_IMAGE_BYTES : MAX_IMPORT_AUDIO_BYTES, checkLive);
  return { bytes: scanned.totalBytes, hash: scanned.hash };
}

export async function importMotionFont(
  session: ProjectSession, sourceRoot: string, relativePath: string, checkLive: () => void = () => undefined, expectedHash?: string,
): Promise<{ hash: string; ext: "woff2"; bytes: number }> {
  const { bytes, hash } = await readCheckedFont(sourceRoot, relativePath, checkLive);
  if (expectedHash !== undefined && hash !== expectedHash) throw new StaleImportSourceError();
  checkLive();
  await writeOnce(session.dir, `media/${hash.slice(0, 2)}/${hash}.woff2`, bytes);
  return { hash, ext: "woff2", bytes: bytes.length };
}

async function copyVerified(
  srcPath: string, dstPath: string, expected: Stats, totalBytes: number, hash: string, kind: string, checkLive: () => void,
): Promise<void> {
  const reader = await open(srcPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let writer: Awaited<ReturnType<typeof open>> | undefined;
  try {
    writer = await open(dstPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    const verifyStat = await reader.stat();
    if (!sameFile(verifyStat, expected) || verifyStat.size !== totalBytes) throw new StaleImportSourceError();
    const chunk = Buffer.allocUnsafe(Math.min(STREAM_CHUNK_BYTES, totalBytes));
    const verifyDigest = createHash("sha1");
    let writtenTotal = 0;
    for (;;) {
      checkLive();
      const { bytesRead } = await reader.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      writtenTotal += bytesRead;
      if (writtenTotal > totalBytes) throw new StaleImportSourceError();
      const view = chunk.subarray(0, bytesRead);
      verifyDigest.update(view);
      await writer.writeFile(view);
    }
    if (writtenTotal !== totalBytes || verifyDigest.digest("hex") !== hash) throw new StaleImportSourceError();
    await writer.sync();
  } finally {
    // Settle both closes independently so one failure cannot leak the other descriptor.
    await Promise.allSettled([writer?.close(), reader.close()]);
  }
}

export async function importMotionMedia(
  session: ProjectSession, sourceRoot: string, relativePath: string, kind: "image" | "audio", checkLive: () => void = () => undefined, expectedHash?: string,
): Promise<{ hash: string; ext: string; durationMs?: number }> {
  const ext = fileExtension(relativePath);
  const allowed: readonly string[] = kind === "image" ? IMAGE_EXTENSIONS : AUDIO_EXTENSIONS;
  if ((kind !== "image" && kind !== "audio") || !allowed.includes(ext)) unsupported(`Imported ${kind} file type is not supported.`);
  const { srcPath, expected, hash, totalBytes, size } = await scanAssetFile(
    sourceRoot, relativePath, ext, kind, kind === "image" ? MAX_IMPORT_IMAGE_BYTES : MAX_IMPORT_AUDIO_BYTES, checkLive,
  );
  if (expectedHash !== undefined && hash !== expectedHash) throw new StaleImportSourceError();
  const dstPath = await safePath(session.dir, mediaRelativePath(hash, ext), true);
  await mkdir(dirname(dstPath), { recursive: true });
  if (!(await lstat(dstPath).catch(() => undefined))) {
    await copyVerified(srcPath, dstPath, expected, totalBytes, hash, kind, checkLive);
  }
  const remainingMs = () => (Number.isFinite(session.requestDeadline) ? session.requestDeadline - Date.now() : FFPROBE_TIMEOUT_MS);
  const durationMs = kind === "audio" ? await audioDurationMs(session.dir, hash, ext, remainingMs) : undefined;
  await registerMedia(session, parse(mediaRegisterArgs, {
    projectId: session.id, kind, hash, ext, mime: MIME[ext], bytes: totalBytes,
    ...(size ? { width: size.width, height: size.height } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    source: "imported",
  }));
  return durationMs === undefined ? { hash, ext } : { hash, ext, durationMs };
}
