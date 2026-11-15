import { createContext, useContext } from 'react';

/** What a view needs to know about the block that holds it. */
export interface BlockInfo {
  /** The reply is still being written, so what is complete is final but more may follow. */
  streaming: boolean;
  /** Identifies the block across re-renders, or null when it cannot be told apart from another. */
  stateKey: string | null;
}

const NO_BLOCK: BlockInfo = { streaming: false, stateKey: null };

export const BlockContext = createContext<BlockInfo>(NO_BLOCK);

export const useBlock = (): BlockInfo => useContext(BlockContext);
