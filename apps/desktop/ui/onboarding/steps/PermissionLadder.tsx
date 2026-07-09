/**
 * PermissionLadder — wizard step 2 (report Flow A): the three-permission ladder.
 * Renders: one row per macOS grant (mic / accessibility / screen) with a live
 * Astryx status icon mirroring the core's perms:changed snapshot, an "Open
 * Settings" button that deep-links straight to that grant's System Settings
 * pane, and a short step-by-step note on what to toggle once there.
 * Why: the agent is useless without these grants; this is where a new user both
 * sees what's missing AND gets one click to the exact switch. Accessibility is
 * load-bearing — the voice-key event tap can't fire without it, so the next two
 * (live gesture) steps are impossible until it's on. macOS never lets an app
 * flip the switch itself, so the rows confirm each grant live once the user does.
 * How it fits: Wizard owns the perms subscription and passes the snapshot down;
 * each button → openPermission(perm) → the `open_permission` command → Rust
 * spawns `open` on the pane URL (src-tauri/src/permissions.rs).
 */
import { Icon } from '@astryxdesign/core/Icon';
import { openPermission } from '../../shared/ipc.js';
import { PERMS_BYPASS } from '../../shared/devFlags.js';
import type { PermsChangedPayload } from '../../shared/events.js';
import { BTN, STEP_LEAD, STEP_TITLE, stepClass } from '../classnames';

/** One ladder row: a fixed status slot + label/hint + the "Open Settings"
 * button. The fixed-width icon slot is what keeps every label starting at the
 * same x, so the column reads as one clean list. */
function Row(props: {
  perm: 'mic' | 'accessibility' | 'screen';
  label: string;
  hint: string;
  /** true = granted, false = denied, null = the core can't observe it yet. */
  granted: boolean | null;
}): React.JSX.Element {
  const ok = props.granted === true;
  return (
    <li
      className="flex items-center gap-3.5 rounded-card border border-stroke px-4 py-3 text-left"
      data-perm={props.perm}
    >
      {/* Status slot — green check when granted, amber triangle when denied, a
          muted dot while the grant is still unobservable (null); never a red
          warning for a permission macOS may well already have. */}
      <span className="flex w-5 justify-center" aria-hidden="true">
        {ok ? (
          <Icon icon="success" size="sm" color="success" />
        ) : props.granted === false ? (
          <Icon icon="warning" size="sm" color="warning" />
        ) : (
          <span className="size-1.5 rounded-full bg-text-dim" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="type-caption">{props.label}</span>
        <span className="type-caption">{props.hint}</span>
      </span>
      {/* The button always reads "Open Settings" — the OS is the source of
          truth, so even a granted row can reopen the pane to revoke/verify. */}
      <button className={`${BTN} type-button`} onClick={() => void openPermission(props.perm)}>
        Open Settings
      </button>
    </li>
  );
}

/** Step 2 panel. `perms` is the snapshot Wizard subscribes to (null before the
 * first perms:changed); the rows render its tri-state grants and flip live. */
export function PermissionLadder({
  active,
  perms,
}: {
  active: boolean;
  perms: PermsChangedPayload | null;
}): React.JSX.Element {
  const mic = perms ? perms.mic : null;
  const accessibility = perms ? perms.accessibility : false;
  const screen = perms ? perms.screen : null;
  // All three are required. Accessibility + Screen are observable, so they gate
  // hard; mic can't be watched (null) — treat only an explicit denial as
  // blocking so an unwatchable grant never traps the user (its real prompt
  // fires when voxd first captures in the next step).
  const ready = accessibility === true && screen === true && mic !== false;

  return (
    <section className={stepClass(active)} data-step="1">
      <h2 className={STEP_TITLE}>Grant three permissions</h2>
      <p className={STEP_LEAD}>So Vox can hear you, act for you, and see your screen.</p>

      <ul className="m-0 flex w-full max-w-[440px] list-none flex-col gap-2.5 p-0">
        <Row perm="mic" label="Microphone" hint="so vox can hear you" granted={mic} />
        <Row
          perm="accessibility"
          label="Accessibility"
          hint="so vox can type, click, and read"
          granted={accessibility}
        />
        <Row
          perm="screen"
          label="Screen Recording"
          hint="so vox can see what you see"
          granted={screen}
        />
      </ul>

      {/* Readiness line: says what's needed, then flips green once the gate
          clears. type-caption (not type-hint) so it stays sentence-case —
          type-hint is unlayered and force-uppercases. */}
      <p className="m-0 flex items-center gap-1.5 type-caption">
        {ready ? (
          <>
            <Icon icon="success" size="sm" color="success" />
            <span className="text-success">You&rsquo;re set — continue to try it out.</span>
          </>
        ) : (
          <span className="text-balance text-text-dim">
            Microphone, Accessibility &amp; Screen are all required
          </span>
        )}
      </p>

      {/* Dev-only: when the local bypass is on, Next is enabled without real
          grants — say so, so an unexpectedly-unlocked gate isn't mistaken for a
          bug. Absent entirely in production builds (PERMS_BYPASS is false). */}
      {PERMS_BYPASS && (
        <span className="type-caption text-accent-agent">
          dev: permission gate bypassed (VITE_VOX_ENV=local)
        </span>
      )}
    </section>
  );
}
