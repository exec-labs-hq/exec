/**
 * The entry gate between authentication and the Console.
 *
 * Every state here holds the window on one calm, centred surface. It never
 * renders the Console underneath, because flashing local projects before the
 * cloud Workspace resolves would show work the person has not yet chosen a
 * context for.
 *
 * These surfaces use design-system tokens only. There are no company colours,
 * no avatars, and no Workspace cards: repeated Workspaces are dense rows.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

import { AnimatedExecWordmark } from '../features/home/components/AnimatedExecWordmark.js';
import { ErrorNotice } from '../components/ErrorNotice.js';
import { StartupStatus } from '../components/StartupStatus.js';
import { showErrorToast } from '../components/toast.js';
import { useOrganization } from './OrganizationProvider.js';
import { MAX_WORKSPACE_NAME_LENGTH } from './types.js';
import type { OrganizationSummary } from './types.js';

/** The shared frame: one readable measure, never a marketing layout. */
function GateSurface({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <main className="col-span-full flex h-full w-full items-center justify-center bg-background px-6 py-10">
      <section className="w-full max-w-[360px] text-center">
        <AnimatedExecWordmark className="mx-auto mb-2 scale-150" />
        <div className="mt-3">{children}</div>
      </section>
    </main>
  );
}

/** A restrained status line rather than skeleton cards, so geometry stays stable. */
function GateStatus(): React.JSX.Element {
  return <StartupStatus />;
}

/** Calm neutral recovery surface while projecting the workspace failure to Toast. */
function GateRecovery({ onRetry }: { onRetry: () => Promise<void> }): React.JSX.Element {
  return (
    <div className="text-center">
      <ErrorNotice
        title="Workspace unavailable"
        description="Exec couldn't load your workspace right now."
        action={{ label: 'Try again', onClick: onRetry }}
      />
      <StartupStatus />
      <Button
        label="Try again"
        variant="secondary"
        size="md"
        className="mt-6 w-full"
        clickAction={() => onRetry()}
      />
    </div>
  );
}

/**
 * Confirm the first Workspace name.
 *
 * The suggestion comes from the server so every client behaves identically. It
 * is only a suggestion: it creates no domain claim and no verified-company
 * marker, because a work email does not prove control of a company.
 */
function CreateWorkspace({
  suggestedName,
  heading,
  onCancel,
}: {
  suggestedName: string;
  heading: string;
  onCancel?: () => void;
}): React.JSX.Element {
  const { create } = useOrganization();
  const [name, setName] = useState(suggestedName);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const trimmed = name.trim();
  const valid = trimmed.length > 0 && trimmed.length <= MAX_WORKSPACE_NAME_LENGTH;

  return (
    <form
      className="text-left"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || busy) return;
        setBusy(true);
        // The provider owns the outcome, including the reconciling path. It
        // never resubmits, so this form does not re-enable on a slow response.
        void create(trimmed).catch(() => {
          setBusy(false);
          showErrorToast("Couldn't create workspace. Try again.", 'org:create');
        });
      }}
    >
      <h1 className="text-center type-display text-foreground">{heading}</h1>
      <p className="mt-1.5 text-center type-caption text-muted-foreground">
        A workspace keeps your team, access, and usage together.
      </p>

      <label htmlFor="workspace-name" className="mt-6 block type-caption font-medium text-foreground">
        Workspace name
      </label>
      <input
        id="workspace-name"
        aria-describedby="workspace-name-hint"
        ref={inputRef}
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={MAX_WORKSPACE_NAME_LENGTH}
        autoComplete="off"
        spellCheck={false}
        className={
          'mt-1.5 h-9 w-full rounded-sm border border-border bg-card px-3 type-caption text-foreground '
          + 'outline-none transition-colors duration-(--duration-fast) focus:border-border-strong '
          + 'focus-visible:ring-2 focus-visible:ring-ring'
        }
      />
      <p id="workspace-name-hint" className="mt-2 type-hint normal-case tracking-normal text-muted-foreground">
        You can invite teammates after setup.
      </p>

      <div className="mt-6 flex flex-col-reverse gap-2">
        {onCancel && (
          <Button
            type="button"
            label="Cancel"
            variant="ghost"
            size="md"
            className="w-full"
            onClick={onCancel}
          />
        )}
        <Button
          type="submit"
          label="Continue"
          variant="primary"
          size="md"
          isDisabled={!valid || busy}
          isLoading={busy}
          className="w-full"
        />
      </div>
    </form>
  );
}

/** Choose among existing memberships. Dense rows, never cards. */
function ChooseWorkspace({ memberships }: { memberships: OrganizationSummary[] }): React.JSX.Element {
  const { activate } = useOrganization();
  const [creating, setCreating] = useState(false);

  if (creating) {
    return <CreateWorkspace suggestedName="" heading="Create workspace" onCancel={() => setCreating(false)} />;
  }
  return (
    <div className="text-left">
      <h1 className="text-center type-display text-foreground">Choose a workspace</h1>
      <ul className="mt-4 border-t border-border">
        {memberships.map((membership) => (
          <li key={membership.id}>
            <button
              type="button"
              onClick={() => { void activate(membership.id); }}
              className="flex w-full items-center justify-between gap-3 border-b border-border py-2.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 truncate type-caption font-medium text-foreground">{membership.name}</span>
              {/* Role is readable text, never a colour-only indicator. */}
              <span className="shrink-0 type-hint normal-case tracking-normal text-muted-foreground">
                {membership.current_role === 'org:admin' ? 'Admin' : 'Member'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-5">
        <Button
          onClick={() => setCreating(true)}
          label="Create workspace"
          variant="secondary"
          size="md"
          className="w-full"
        />
      </div>
    </div>
  );
}

/**
 * Gate the Console on an active Workspace.
 *
 * `children` is only rendered in the `ready` state. Nothing here falls back to
 * stale organization state when the cloud is unavailable: an explicit, honest
 * recovery surface is safer than showing permissions that may no longer hold.
 */
export function OrganizationGate({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { state, refresh } = useOrganization();

  switch (state.kind) {
    case 'ready':
      return <>{children}</>;
    case 'required':
      return (
        <GateSurface>
          <CreateWorkspace suggestedName={state.suggestedName} heading="Create your workspace" />
        </GateSurface>
      );
    case 'choice_required':
      return (
        <GateSurface>
          <ChooseWorkspace memberships={state.memberships} />
        </GateSurface>
      );
    case 'activating':
      return <GateSurface><GateStatus /></GateSurface>;
    case 'reconciling':
      // No retry is offered on purpose: the create may already have succeeded.
      return <GateSurface><GateStatus /></GateSurface>;
    case 'loading':
      return <GateSurface><GateStatus /></GateSurface>;
    case 'error':
      return (
        <GateSurface>
          <GateRecovery onRetry={refresh} />
        </GateSurface>
      );
  }
}
