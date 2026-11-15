import { useEffect, useRef, useState } from 'react';

import { isExternalHttpUrl } from '../../../entities/workspace/model/workspace-link.js';
import { openExternalUrl } from '../../../platform/tauri/window.js';
import { useIntelligentUiHost } from '../runtime/host.js';
import { oneOf, text, type Props } from './props.js';

export const MAX_MESSAGE_LENGTH = 4_000;
const FEEDBACK_MS = 1_500;

const VARIANT = {
  primary: 'bg-primary text-primary-foreground enabled:hover:bg-primary/90',
  secondary: 'border border-border text-foreground interactive-surface',
  quiet: 'text-muted-foreground interactive-surface',
} as const;

/** The three things a view may do outside itself. Each runs only from a click, and sends only what the view wrote. */
export function ActionButton({ props }: { props: Props }): React.JSX.Element {
  const host = useIntelligentUiHost();
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const label = text(props.content);
  const action = oneOf(props.action, ['send', 'copy', 'open'] as const, 'send');
  const payload = (action === 'send' ? text(props.message) || label : text(props.text) || label).slice(0, MAX_MESSAGE_LENGTH);
  const url = text(props.url);
  const available = action === 'send' ? host.send !== undefined && payload.trim() !== '' : action === 'open' ? isExternalHttpUrl(url) : payload.trim() !== '';
  const disabled = props.disabled === true || !available || (action === 'send' && done);

  const acknowledge = (): void => {
    setDone(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(false), FEEDBACK_MS);
  };
  const run = (): void => {
    if (action === 'send') host.send?.(payload);
    else if (action === 'copy') void navigator.clipboard.writeText(payload).catch(() => undefined);
    else if (host.openUrl) host.openUrl(url);
    else void openExternalUrl(url);
    acknowledge();
  };
  return (
    <button
      type="button" disabled={disabled} onClick={run}
      className={`inline-flex h-7 w-fit max-w-full items-center rounded-sm px-3 type-button transition-[background-color,opacity] duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT[oneOf(props.variant, ['primary', 'secondary', 'quiet'] as const, 'secondary')]}`}
    >
      <span className="truncate">{action === 'copy' && done ? 'Copied' : label}</span>
    </button>
  );
}
