import { useState } from 'react';

import { SettingsInput } from '../../primitives/public.js';
import { tokenizeTerminalArguments } from '../model/terminal-agent.js';

interface TerminalArgumentChipsProps {
  label: string;
  tokens: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  helper?: string;
}

/** Literal argv chips. Whitespace is the only delimiter and no shell parsing occurs. */
export function TerminalArgumentChips({
  label,
  tokens,
  onChange,
  disabled = false,
  helper,
}: TerminalArgumentChipsProps): React.JSX.Element {
  const [pending, setPending] = useState('');
  const inputId = `terminal-agent-args-${label.replace(/\s+/g, '-').toLowerCase()}`;
  const commit = (text: string): void => {
    const next = tokenizeTerminalArguments(text);
    if (next.length > 0) onChange([...tokens, ...next]);
    setPending('');
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label className="type-hint normal-case tracking-normal text-muted-foreground" htmlFor={inputId}>{label}</label>
      {tokens.length > 0 && (
        <ul className="flex flex-wrap items-center gap-1" aria-label={`${label}, ${tokens.length} in total`}>
          {tokens.map((token, index) => (
            // Index preserves two intentional, identical argv positions.
            // eslint-disable-next-line react/no-array-key
            <li key={`${token}-${index}`}>
              <span className="flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                <span className="max-w-[18rem] truncate">{token}</span>
                <button
                  type="button"
                  aria-label={`Remove argument ${token}`}
                  disabled={disabled}
                  onClick={() => onChange(tokens.filter((_, position) => position !== index))}
                  className="text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground"
                >
                  ×
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <SettingsInput
        id={inputId}
        value={pending}
        onChange={(value) => { if (/\s$/.test(value)) commit(value); else setPending(value); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); commit(pending); }
          if (event.key === 'Backspace' && pending === '' && tokens.length > 0) {
            event.preventDefault();
            setPending(tokens[tokens.length - 1] ?? '');
            onChange(tokens.slice(0, -1));
          }
        }}
        onBlur={() => commit(pending)}
        placeholder="type or paste arguments"
        disabled={disabled}
        mono
      />
      {helper && <p className="type-hint normal-case tracking-normal text-muted-foreground">{helper}</p>}
    </div>
  );
}
