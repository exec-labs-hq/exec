/**
 * The one hue every lane uses: kind tiles in the rail, the Add panel and every ready clip. Kind is told by the
 * icon and the content (waveform, film strip, label), not by colour, so the cut reads as one calm surface and the
 * accent is left for what matters: selection and the playhead. Class names are written out whole because
 * Tailwind only emits classes it can read in source.
 */
export const TRACK_TINT = {
  /** A kind tile in the rail or the Add panel. */
  tile: 'bg-primary/15 text-primary',
  /** A ready clip: fill, edge, and the colour its waveform or film strip is drawn in (currentColor). */
  clip: 'border-primary/35 bg-primary/15 text-primary hover:bg-primary/25',
} as const;
