import { ClerkFailed, Show } from '@clerk/react';
import { useEffect, type ReactNode } from 'react';

import { OrchestrationProvider } from '../../../features/orchestration/public.js';
import { NotificationProvider } from '../../../features/notifications/public.js';
import { AccountLoopsBoundary } from './AccountLoopsBoundary.js';
import { OrganizationGate, OrganizationProvider } from '../../../organization/index.js';
import { ClerkSessionBridge } from '../../providers/ClerkSessionBridge.js';
import { TauriClerkProvider } from '../../providers/TauriClerkProvider.js';
import { ReloadOnAuthSessionChange } from './ReloadOnAuthSessionChange.js';
import { ConsoleSignOutBoundary } from './ConsoleSignOutBoundary.js';
import { RevealAuthWindow } from './RevealAuthWindow.js';
import { companionSync } from '../../../platform/tauri/companion.js';
import { createLogger } from '../../../platform/logging/index.js';

const log = createLogger('auth');

function SignedOutConsoleNotice(): React.JSX.Element {
  useEffect(() => {
    void companionSync(null).catch(() => undefined);
  }, []);
  return <main className="grid h-full place-items-center text-sm text-muted-foreground">Sign in to continue.</main>;
}

/** Gates the Console application composition behind the native Clerk session. */
export function ConsoleAuthRoot({ children }: { children: ReactNode }): React.JSX.Element {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
  if (!publishableKey) {
    log.error('VITE_CLERK_PUBLISHABLE_KEY is not configured');
    return <main className="grid h-full place-items-center text-sm text-muted-foreground">Sign-in isn't available right now. Please try again.</main>;
  }

  return (
    <>
      <ReloadOnAuthSessionChange />
      <TauriClerkProvider publishableKey={publishableKey} signInFallbackRedirectUrl="/auth/">
        <ClerkSessionBridge continuous />
        <ConsoleSignOutBoundary>
          {/* Keep the signed-in boundary boxless. #root owns the Console grid, so
              a DOM wrapper would place the entire shell in the sidebar column. */}
          {/* Every authenticated person needs one active Workspace before the
              Console is usable. The gate holds the window on a calm surface until
              the cloud snapshot resolves, so local projects never flash before
              the team boundary is known. */}
          <Show when="signed-in">
            <OrganizationProvider>
              <OrganizationGate>
                {/* Loops are local, so this provider sits inside the signed-in
                    gate but needs nothing from the cloud: the attention count in
                    Home and the sidebar comes from this Mac. */}
                <AccountLoopsBoundary>
                  {/* Delegation is local too, and shares the same authoritative
                      snapshot the sidebar card and strips read. */}
                  <OrchestrationProvider>
                    {/* The inbox sits inside both, because it shows what either
                        of them produced and reconciles the cloud sources the
                        window owns. */}
                    <NotificationProvider>
                      {children}
                    </NotificationProvider>
                  </OrchestrationProvider>
                </AccountLoopsBoundary>
              </OrganizationGate>
            </OrganizationProvider>
          </Show>
          <Show when="signed-out">
            <RevealAuthWindow />
            <SignedOutConsoleNotice />
          </Show>
          <ClerkFailed>
            <RevealAuthWindow />
            <SignedOutConsoleNotice />
          </ClerkFailed>
        </ConsoleSignOutBoundary>
      </TauriClerkProvider>
    </>
  );
}
