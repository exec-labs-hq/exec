import { sha1 } from '@noble/hashes/sha1';
import { bytesToHex } from '@noble/hashes/utils';

export {
  DERIVED_FILL_PREFIX,
  derivedFillKey,
  isPresentedAudioClip,
  parseDerivedFillKey,
  type DerivedFillFile,
  type NodeMedia,
  type NodeMediaKind
} from './media';

export function computeImageHash(data: Uint8Array): string {
  return bytesToHex(sha1(data));
}
