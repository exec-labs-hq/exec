import { AnimatedExecWordmark } from '../features/home/components/AnimatedExecWordmark.js';
import { ErrorNotice } from '../components/ErrorNotice.js';
import { StartupStatus } from '../components/StartupStatus.js';

/** Retrying provider loading never deletes a valid saved login. */
export function AuthProviderState({ state }: { state: 'loading' | 'error' }): React.JSX.Element {
  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-[360px] flex-col items-center justify-center text-center">
        <AnimatedExecWordmark className="mx-auto mb-2 scale-150" />
        <div className="mt-3 flex items-center justify-center">
          {state === 'error' ? (
            <>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="type-button flex h-9 items-center justify-center rounded-sm border border-border bg-card px-3.5 text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong interactive-surface focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong"
              >Try again</button>
              <ErrorNotice
                title="Sign-in isn't available right now. Please try again."
                action={{ label: 'Try again', onClick: () => window.location.reload() }}
              />
            </>
          ) : <StartupStatus />}
        </div>
      </section>
    </main>
  );
}
