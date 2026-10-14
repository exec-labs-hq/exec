import { useEffect, useRef } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { KeyGlyph } from '../../../../components/icons/index.js';
import { usePasswordPrompt } from '../runtime/usePasswordPrompt.js';

interface PasswordButtonProps {
  label: string;
  url: string;
  onManage: () => void;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/**
 * The key at the end of the address field: offers to save a sign-in the page
 * just submitted, and fills a saved one. Hidden when there is nothing to do.
 */
export function PasswordButton({ label, url, onManage }: PasswordButtonProps): React.JSX.Element | null {
  const prompt = usePasswordPrompt(label, url);
  const rootRef = useRef<HTMLDivElement>(null);
  const { open, close } = prompt;

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('mousedown', outside);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('mousedown', outside);
      window.removeEventListener('keydown', escape);
    };
  }, [open, close]);

  if (!prompt.visible) return null;
  const pending = prompt.offer !== null;

  return (
    <div ref={rootRef} className="relative flex shrink-0">
      <Tooltip content={pending ? 'Save password' : 'Saved passwords'} hasHoverIndication={false}>
        <button
          type="button"
          onClick={prompt.toggle}
          aria-label={pending ? 'Save password' : 'Saved passwords'}
          aria-expanded={open}
          className={`flex size-5 items-center justify-center rounded-sm transition-colors ${
            pending ? 'text-primary' : 'text-icon-secondary interactive-surface hover:text-foreground'
          }`}
        >
          <Icon icon={KeyGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>

      {open && (
        <div
          role="dialog"
          aria-label={pending ? 'Save password' : 'Saved passwords'}
          className="absolute right-0 top-7 z-50 w-72 rounded-card border border-border bg-popover p-3 text-[12px] text-foreground shadow-floating"
        >
          {prompt.offer ? (
            <>
              <p className="font-medium">{prompt.offer.update ? 'Update saved password?' : 'Save password?'}</p>
              <p className="mt-1 truncate text-muted-foreground">
                {prompt.offer.username || 'No username'} on {hostOf(prompt.offer.origin)}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">Stored in your macOS Keychain.</p>
              <div className="mt-3 flex justify-end gap-2">
                <Button label="Not now" variant="secondary" size="sm" onClick={() => prompt.answer(false)} />
                <Button label={prompt.offer.update ? 'Update' : 'Save'} variant="primary" size="sm" onClick={() => prompt.answer(true)} />
              </div>
            </>
          ) : (
            <>
              <p className="px-1 pb-1 text-[11px] text-muted-foreground">Fill a saved password</p>
              <ul className="-mx-1">
                {prompt.logins.map((login) => (
                  <li key={login.id}>
                    <button
                      type="button"
                      onClick={() => prompt.fill(login.id)}
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left interactive-surface"
                    >
                      <Icon icon={KeyGlyph} size="xsm" color="secondary" />
                      <span className="min-w-0 flex-1 truncate">{login.username || 'No username'}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => { close(); onManage(); }}
                className="mt-1 w-full rounded-sm px-1 py-1 text-left text-[11px] text-muted-foreground interactive-surface hover:text-foreground"
              >
                Manage passwords
              </button>
            </>
          )}
          {prompt.error && <p role="alert" className="mt-2 text-[11px] text-danger">{prompt.error}</p>}
        </div>
      )}
    </div>
  );
}
