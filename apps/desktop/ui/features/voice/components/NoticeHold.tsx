import type { ReactNode } from 'react';

import { useNoticeHold } from '../runtime/useNoticeHold.js';

/**
 * Wraps a self-dismissing notice without adding a box (`display: contents`): while the pointer or
 * keyboard focus is inside, `onHeldChange(true)` tells the owner to stop its timer; Escape dismisses.
 */
export function NoticeHold({ active, onHeldChange, onEscape, children }: {
  active: boolean;
  onHeldChange: (held: boolean) => void;
  onEscape?: () => void;
  children: ReactNode;
}): React.JSX.Element {
  const bindings = useNoticeHold(active, onHeldChange, onEscape);
  return <div className="contents" {...bindings}>{children}</div>;
}
