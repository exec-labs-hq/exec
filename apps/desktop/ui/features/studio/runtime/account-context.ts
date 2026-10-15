import { createContext } from 'react';

/** The account every canvas in this window belongs to; provided by the workspace provider. */
export const StudioAccountContext = createContext<string | null>(null);
