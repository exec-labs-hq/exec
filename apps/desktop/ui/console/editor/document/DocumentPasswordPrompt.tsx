/**
 * Unlocking a password-protected document, without leaving the application.
 *
 * Sending someone to another application to read a file they have the password
 * for is a dead end dressed up as advice. The password is asked for here, used
 * for one open attempt, and forgotten.
 *
 * It deliberately borrows the message primitive's geometry so unlocking looks
 * like part of reading the document rather than a security interruption bolted
 * on the side. The one addition is a field, because a password is an input, not
 * an action, and the primitive's "exactly one action" rule is about choices a
 * person has to make rather than about controls on the screen.
 *
 * The password is never stored, never logged, and never persisted. It lives in
 * this component's state for the length of one attempt and is dropped when the
 * document opens or the tab closes.
 */
import { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';

export function DocumentPasswordPrompt({
  incorrect,
  onSubmit,
  onOpenExternally,
}: {
  /** A previous attempt was refused, which needs different words. */
  incorrect: boolean;
  onSubmit: (password: string) => void;
  onOpenExternally: () => void;
}): React.JSX.Element {
  const [password, setPassword] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus the field on arrival and after a refusal, so a second attempt is
  // typing rather than clicking and then typing.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [incorrect]);

  const submit = (): void => {
    if (password.length === 0) return;
    onSubmit(password);
  };

  return (
    <div className="grid h-full place-items-center px-6">
      <div
        className="flex w-full max-w-[320px] flex-col items-center text-center"
        style={{ height: 232, justifyContent: 'flex-start', paddingTop: 40 }}
      >
        <Lock size={28} strokeWidth={1.5} aria-hidden className="text-muted-foreground" />

        <div className="mt-4 flex flex-col items-center gap-1.5">
          <p className="type-message font-medium text-foreground" style={{ textWrap: 'balance' }}>
            This file is password protected
          </p>
          <p className="type-caption text-muted-foreground" role={incorrect ? 'alert' : undefined}>
            {incorrect ? "That password didn't work. Try again" : 'Enter its password to read it'}
          </p>
        </div>

        <form
          className="mt-5 flex w-full items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <input
            ref={inputRef}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-label="Document password"
            aria-invalid={incorrect}
            // A document password belongs to the file, not to an account, so
            // offering to save it in a password manager would be wrong.
            autoComplete="off"
            data-1p-ignore
            className="h-8 min-w-0 flex-1 rounded-compact-control border border-border bg-background px-2.5 type-caption text-foreground outline-none focus-visible:border-ring"
          />
          <button
            type="submit"
            disabled={password.length === 0}
            className="h-8 shrink-0 rounded-compact-control border border-border px-3 type-caption text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Open
          </button>
        </form>

        {/*
          Kept quiet and secondary. Someone without the password still needs a
          way forward, but it must not compete with the field they are aiming
          for when they do have it.
        */}
        <button
          type="button"
          onClick={onOpenExternally}
          className="mt-3 rounded-compact-control px-2.5 py-1 type-caption text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Open in default app
        </button>
      </div>
    </div>
  );
}
