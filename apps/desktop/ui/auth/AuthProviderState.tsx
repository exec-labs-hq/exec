import { ExecWordmark } from '../components/ExecWordmark.js';
import { LoadingIndicator } from '../components/LoadingIndicator.js';

/** Retrying provider loading never deletes a valid saved login. */
export function AuthProviderState({ state }: { state: 'loading' | 'error' }): React.JSX.Element {
  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-[360px] flex-col items-center justify-center text-center">
        <ExecWordmark className="mx-auto" />
        <div className="mt-3 flex items-center justify-center">
          {state === 'error' ? (
            <div className="flex flex-col items-center justify-center gap-3">
              <p className="type-caption text-destructive" role="alert">Sign-in isn't available right now. Please try again.</p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="type-button flex h-9 items-center justify-center rounded-sm border border-border bg-card px-3.5 text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong"
              >Try again</button>
            </div>
          ) : <LoadingIndicator label="Preparing secure sign-in" className="justify-center text-center type-caption text-muted-foreground" />}
        </div>
      </section>
    </main>
  );
}
