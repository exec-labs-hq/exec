export type NodeMediaKind = 'video' | 'audio'

export interface NodeMedia {
  kind: NodeMediaKind
  hash?: string
  ext?: string
  pending?: boolean
  durationMs?: number
  trimOutMs?: number
  fadeOutMs?: number
  fps?: number
  hasAudio?: boolean
  width?: number
  height?: number
}

/**
 * A ready audio clip. The app presents it as its own card over the canvas, so the canvas leaves its hover outline
 * off: the 1px stroke straddles the node edge and would show as a ring around the card.
 */
export function isPresentedAudioClip(media: NodeMedia | null | undefined): boolean {
  return media?.kind === 'audio' && media.pending !== true && Boolean(media.hash) && Boolean(media.ext)
}

export const DERIVED_FILL_PREFIX = 'derived:'
export type DerivedFillFile = 'poster-v1.jpg' | 'peaks-v1.png'

const HASH_PATTERN = /^[a-f0-9]{40}$/

export function derivedFillKey(hash: string, kind: NodeMediaKind): string {
  return `${DERIVED_FILL_PREFIX}${hash}/${kind === 'video' ? 'poster-v1.jpg' : 'peaks-v1.png'}`
}

export function parseDerivedFillKey(
  value: string
): { hash: string; file: DerivedFillFile } | null {
  if (!value.startsWith(DERIVED_FILL_PREFIX)) return null
  const rest = value.slice(DERIVED_FILL_PREFIX.length)
  const slash = rest.indexOf('/')
  if (slash !== 40) return null
  const hash = rest.slice(0, slash)
  const file = rest.slice(slash + 1)
  if (!HASH_PATTERN.test(hash)) return null
  if (file !== 'poster-v1.jpg' && file !== 'peaks-v1.png') return null
  return { hash, file }
}
