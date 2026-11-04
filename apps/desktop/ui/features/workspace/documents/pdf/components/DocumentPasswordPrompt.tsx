import { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';

export function DocumentPasswordPrompt({ incorrect, onSubmit, onOpenExternally }: {
  incorrect: boolean;
  onSubmit: (password: string) => void;
  /** Absent when the file has no path to hand to another app. */
  onOpenExternally: (() => void) | null;
}): React.JSX.Element {
  const [password, setPassword] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, [incorrect]);
  const submit = (): void => { if (password.length > 0) onSubmit(password); };
  return <div className="grid h-full place-items-center px-6"><div className="flex w-full max-w-[320px] flex-col items-center text-center" style={{ height: 232, justifyContent: 'flex-start', paddingTop: 40 }}>
    <Lock size={28} strokeWidth={1.5} aria-hidden className="text-muted-foreground" />
    <div className="mt-4 flex flex-col items-center gap-1.5"><p className="type-message font-medium text-foreground" style={{ textWrap: 'balance' }}>This file is password protected</p><p className="type-caption text-muted-foreground" role={incorrect ? 'alert' : undefined}>{incorrect ? "That password didn't work. Try again" : 'Enter its password to read it'}</p></div>
    <form className="mt-5 flex w-full items-center gap-1.5" onSubmit={(event) => { event.preventDefault(); submit(); }}><input ref={inputRef} type="password" value={password} onChange={(event) => setPassword(event.target.value)} aria-label="Document password" aria-invalid={incorrect} autoComplete="off" data-1p-ignore className="h-8 min-w-0 flex-1 rounded-compact-control border border-border bg-background px-2.5 type-caption text-foreground outline-none focus-visible:border-ring" /><button type="submit" disabled={password.length === 0} className="h-8 shrink-0 rounded-compact-control border border-border px-3 type-caption text-foreground transition-colors interactive-surface disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Open</button></form>
    {onOpenExternally && <button type="button" onClick={onOpenExternally} className="mt-3 rounded-compact-control px-2.5 py-1 type-caption text-muted-foreground transition-colors interactive-surface hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Open in default app</button>}
  </div></div>;
}
