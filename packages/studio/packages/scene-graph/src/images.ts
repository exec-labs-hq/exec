import { sha1 } from '@noble/hashes/sha1';
import { bytesToHex } from '@noble/hashes/utils';

export function computeImageHash(data: Uint8Array): string {
  return bytesToHex(sha1(data));
}
