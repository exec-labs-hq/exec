/** Prose measure shared by the Canvas document and its block lane. */
export const PROSE_WIDTH = 680;

/** The widest a block widget may grow while remaining centred on prose. */
export const BLOCK_LANE_WIDTH = 960;

/** Half the breakout, applied as a symmetric negative margin. */
export const BLOCK_LANE_BREAKOUT = (BLOCK_LANE_WIDTH - PROSE_WIDTH) / 2;
