import { createContext, useContext } from 'react';

/** What a view may ask of the surface that shows it. Each is optional: a surface offers only what it can do. */
export interface IntelligentUiHost {
  /** Sends text as the person's next message. Absent where the surface cannot send. */
  send?: (text: string) => void;
  /** Opens an http(s) address. The view has already checked the scheme. */
  openUrl?: (url: string) => void;
  /** The conversation this surface shows, so a lesson in it can be spoken when a spoken request asked for it. */
  conversationId?: string;
}

const NO_HOST: IntelligentUiHost = {};

export const IntelligentUiHostContext = createContext<IntelligentUiHost>(NO_HOST);

export const useIntelligentUiHost = (): IntelligentUiHost => useContext(IntelligentUiHostContext);
