/**
 * The cloud Workspace context that gates the Console.
 *
 * Why this exists: a signed-in person without an active Workspace has no team
 * boundary, so administration, usage attribution, and every future shared cloud
 * resource would be ambiguous. The Console therefore does not render until this
 * provider reports `ready`.
 *
 * What it owns: the current cloud snapshot and a finite UI state machine. It
 * owns no policy. Capabilities arrive resolved from the server, and the API
 * independently enforces every request regardless of what was rendered.
 *
 * Activation ordering is the subtle part. Creating or switching a Workspace is
 * only complete once Clerk has minted a *new* token carrying the new `org_id`
 * claim and that token has reached native services. Rendering the Console any
 * earlier would show a Workspace whose requests the API would still reject.
 */
import { useAuth, useClerk, useUser } from '@clerk/react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  organizationBootstrap,
  organizationCreate,
  organizationMutationGet,
} from '../features/organizations/api.js';
import type { OrganizationBootstrap, OrganizationSummary } from '../features/organizations/model/contracts.js';
import { getClerkAuthEpoch, syncClerkSession } from '../platform/tauri/auth.js';
import { normalizeCommandError } from '../platform/tauri/client.js';
import { publishActivatedSession, publishNativeSession } from '../platform/clerk/clerk-native-session.js';
import type { ServiceError } from '../platform/tauri/operations.js';
import { useCoreEvent } from '../components/hooks/index.js';

/** How long to keep polling an uncertain provider outcome before giving up. */
const RECONCILE_POLL_INTERVAL_MS = 1_500;
const RECONCILE_MAX_ATTEMPTS = 20;

/**
 * The finite gate state.
 *
 * `reconciling` deliberately has no retry action: the operation may already have
 * succeeded at the provider, so offering "try again" would invite the duplicate
 * Workspace the whole mutation pipeline exists to prevent.
 */
export type OrganizationGateState =
  | { kind: 'loading' }
  | { kind: 'required'; suggestedName: string }
  | { kind: 'choice_required'; memberships: OrganizationSummary[] }
  | { kind: 'activating'; organizationId: string }
  | { kind: 'reconciling'; operationId: string }
  | { kind: 'ready'; active: OrganizationSummary; memberships: OrganizationSummary[] }
  | { kind: 'error'; error: ServiceError };

export interface OrganizationContextValue {
  state: OrganizationGateState;
  /** The active Workspace, or null while the gate has not resolved. */
  active: OrganizationSummary | null;
  memberships: OrganizationSummary[];
  /** Re-read the cloud snapshot. Safe to call from a retry affordance. */
  refresh: () => Promise<void>;
  /** Create the first or an additional Workspace, then activate it. */
  create: (name: string) => Promise<void>;
  /** Make an existing Workspace active. */
  activate: (organizationId: string) => Promise<void>;
}

const OrganizationContext = createContext<OrganizationContextValue | null>(null);

/** Access the Workspace context. Throws if used outside the provider. */
export function useOrganization(): OrganizationContextValue {
  const value = useContext(OrganizationContext);
  if (!value) throw new Error('useOrganization must be used inside OrganizationProvider');
  return value;
}

/** A client-generated idempotency key. Reused across retries of one intent. */
function idempotencyKey(): string {
  return crypto.randomUUID();
}

export function OrganizationProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { setActive } = useClerk();
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { user } = useUser();
  const [state, setState] = useState<OrganizationGateState>({ kind: 'loading' });

  /**
   * Activation generation. A slow response from an earlier selection must never
   * overwrite a newer one, which is the classic Workspace-switch race.
   */
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const applyBootstrap = useCallback((snapshot: OrganizationBootstrap) => {
    if (!mounted.current) return;
    switch (snapshot.state) {
      case 'ready':
        if (snapshot.active_organization) {
          setState({
            kind: 'ready',
            active: snapshot.active_organization,
            memberships: snapshot.memberships,
          });
          return;
        }
        // A ready state without an organization is a contract violation. Fall
        // through to the chooser rather than rendering an ownerless Console.
        setState({ kind: 'choice_required', memberships: snapshot.memberships });
        return;
      case 'organization_choice_required':
        setState({ kind: 'choice_required', memberships: snapshot.memberships });
        return;
      case 'organization_required':
        setState({ kind: 'required', suggestedName: snapshot.suggested_name ?? '' });
        return;
    }
  }, []);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      // Publish first. The session bridge also does this in the background, but
      // relying on that ordering makes the very first bootstrap a race against
      // it, which surfaces as a spurious signed-out error on a cold start. This
      // is ordered with the bridge and forces a current claim before this gate
      // can render a Workspace.
      if (user) {
        const published = await publishNativeSession(
          { getToken, getAuthEpoch: getClerkAuthEpoch, user, publish: syncClerkSession },
          { skipCache: true },
        );
        if (!published) throw new Error("Couldn't reconnect your workspace. Try again.");
      }
      if (current !== generation.current) return;
      const snapshot = await organizationBootstrap();
      if (current !== generation.current) return;
      applyBootstrap(snapshot);
    } catch (reason) {
      if (current !== generation.current) return;
      if (!mounted.current) return;
      setState({ kind: 'error', error: normalizeCommandError(reason) });
    }
  }, [applyBootstrap, getToken, user]);

  useCoreEvent('auth:workspace-changed', () => {
    // A refreshed token may name another Workspace or none at all. The Console
    // must disappear while bootstrap establishes the matching cloud state.
    setState({ kind: 'loading' });
    void refresh();
  });

  useCoreEvent('auth:session-changed', () => {
    // If native publication later succeeds automatically, re-run the gate so
    // the error screen is not stranded.
    if (state.kind === 'error') {
      void refresh();
    }
  });

  useCoreEvent('service:health', (payload) => {
    if (payload.service === 'core' && payload.state === 'healthy' && state.kind === 'error') {
      void refresh();
    }
  });

  /**
   * Activate a Workspace and wait until native services hold a token that
   * proves it.
   *
   * The ordering matters and is not optional. `setActive` updates the Clerk
   * client, but the signed `org_id` claim only changes when a new token is
   * minted, and Rust only sees it once that token is published. Calling the
   * cloud before both have happened answers under the *previous* Workspace,
   * which the person experiences as a Workspace that cannot be found. The
   * publish step below asserts the claim rather than assuming it propagated.
   */
  const activate = useCallback(async (organizationId: string) => {
    const current = ++generation.current;
    setState({ kind: 'activating', organizationId });
    try {
      const authEpoch = await getClerkAuthEpoch();
      if (current !== generation.current || !mounted.current) return;
      await setActive({ organization: organizationId });
      if (current !== generation.current) return;
      if (!user) throw new Error('no signed-in user to activate a workspace for');
      const published = await publishActivatedSession(
        { getToken, getAuthEpoch: async () => authEpoch, user, publish: syncClerkSession },
        organizationId,
      );
      if (current !== generation.current) return;
      if (!published) {
        // Proceeding here would query the cloud under the previous Workspace
        // and report a misleading "not found" for one the person can see.
        setState({
          kind: 'error',
          error: {
            code: 'organization_activation_failed',
            message: "Couldn't open that workspace. Try again.",
            retryable: true,
            suggestedAction: { kind: 'retry', label: 'Try again' },
          },
        });
        return;
      }
      const snapshot = await organizationBootstrap();
      if (current !== generation.current) return;
      applyBootstrap(snapshot);
    } catch (reason) {
      if (current !== generation.current || !mounted.current) return;
      setState({ kind: 'error', error: normalizeCommandError(reason) });
    }
  }, [applyBootstrap, getToken, setActive, user]);

  /**
   * Poll one reconciling operation to a terminal state.
   *
   * The client must never resubmit here. The operation either completes when the
   * signed webhook confirms the provider resource, or it stays unresolved and
   * the person is returned to a recoverable state.
   */
  const awaitReconciliation = useCallback(async (operationId: string) => {
    const current = generation.current;
    setState({ kind: 'reconciling', operationId });
    for (let attempt = 0; attempt < RECONCILE_MAX_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, RECONCILE_POLL_INTERVAL_MS));
      if (current !== generation.current || !mounted.current) return;
      try {
        const result = await organizationMutationGet(operationId);
        if (current !== generation.current || !mounted.current) return;
        if (result.operation.status === 'succeeded' && result.organization) {
          await activate(result.organization.id);
          return;
        }
        if (result.operation.status === 'failed') break;
      } catch {
        // A transient read failure is not an outcome. Keep polling within bounds.
      }
    }
    if (current !== generation.current || !mounted.current) return;
    await refresh();
  }, [activate, refresh]);

  const create = useCallback(async (name: string) => {
    const key = idempotencyKey();
    const current = ++generation.current;
    setState({ kind: 'loading' });
    try {
      const result = await organizationCreate(name, key);
      if (current !== generation.current || !mounted.current) return;
      if (result.organization) {
        await activate(result.organization.id);
        return;
      }
      await awaitReconciliation(result.operation.operation_id);
    } catch (reason) {
      if (current !== generation.current || !mounted.current) return;
      setState({ kind: 'error', error: normalizeCommandError(reason) });
    }
  }, [activate, awaitReconciliation]);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      generation.current += 1;
      setState({ kind: 'loading' });
      return;
    }
    void refresh();
  }, [isLoaded, isSignedIn, refresh]);

  const value = useMemo<OrganizationContextValue>(() => ({
    state,
    active: state.kind === 'ready' ? state.active : null,
    memberships: state.kind === 'ready'
      ? state.memberships
      : state.kind === 'choice_required' ? state.memberships : [],
    refresh,
    create,
    activate,
  }), [activate, create, refresh, state]);

  return <OrganizationContext.Provider value={value}>{children}</OrganizationContext.Provider>;
}
