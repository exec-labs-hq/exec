import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconAction } from '../../../../components/IconAction.js';
import { showErrorToast } from '../../../../components/toast.js';
import {
  CheckGlyph,
  ChevronsDownGlyph,
  ChevronsUpGlyph,
  CopyGlyph,
} from '../../../../components/icons/index.js';
import { ToolDisclosureContext, type ToolDisclosureRequest } from '../runtime/tool-disclosure.js';

/** One agent response owns its bulk action, including tool details that arrive later. */
export function ToolDisclosureScope({
  children,
  hasToolDetails,
  onCopyAllResponse,
}: {
  children: ReactNode;
  hasToolDetails: boolean;
  onCopyAllResponse?: () => void | Promise<void>;
}): React.JSX.Element {
  const [request, setRequest] = useState<ToolDisclosureRequest | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const expanded = request?.expanded ?? false;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyAll = async (): Promise<void> => {
    if (!onCopyAllResponse) return;
    try {
      await onCopyAllResponse();
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      setCopied(false);
      showErrorToast("Couldn't copy to clipboard. Try again.", 'clipboard:copy');
    }
  };

  const buttonCount = (hasToolDetails ? 1 : 0) + (onCopyAllResponse ? 1 : 0);
  const paddingClass = buttonCount >= 2
    ? '[&>:first-child]:pr-16'
    : buttonCount === 1
      ? '[&>:first-child]:pr-9'
      : '';

  return (
    <ToolDisclosureContext.Provider value={request}>
      <div role="group" aria-label="Agent response" className="relative w-full min-w-0">
        {(hasToolDetails || onCopyAllResponse) && (
          <div className="absolute right-0 top-0 flex items-center gap-0.5">
            {onCopyAllResponse && (
              <IconAction
                label={copied ? 'Copied' : 'Copy all response'}
                icon={copied ? CheckGlyph : CopyGlyph}
                onClick={() => { void handleCopyAll(); }}
              />
            )}
            {hasToolDetails && (
              <IconAction
                label={expanded ? 'Collapse all tool calls' : 'Expand all tool calls'}
                icon={expanded ? ChevronsUpGlyph : ChevronsDownGlyph}
                onClick={() => setRequest({ expanded: !expanded })}
              />
            )}
          </div>
        )}
        {/* Reserve room in the first content block for the response action. */}
        <div className={`flex w-full min-w-0 flex-col gap-2 ${paddingClass}`}>
          {children}
        </div>
      </div>
    </ToolDisclosureContext.Provider>
  );
}
