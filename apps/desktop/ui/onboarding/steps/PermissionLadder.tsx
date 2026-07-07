/**
 * PermissionLadder — wizard step 2 (report Flow A): the three-permission ladder.
 * Renders: one row per macOS grant (mic / accessibility / screen) with a live
 * ✓/⚠/… status dot mirroring the core's perms:changed snapshot.
 * Why: the agent is useless without these grants; the ladder is where a new
 * user sees exactly what is missing and where to fix it.
 * How it fits: core perms watcher → perms:changed → usePerms → row dots;
 * Grant/Open Settings → openHub('perms') (view forwards intent, core routes).
 */
import { useState } from 'react';
import { openHub } from '../../shared/ipc.js';
import { usePerms } from '../../shared/react/index.js';
import { BTN, STEP_TITLE, stepClass } from '../classnames';

/** Ladder-row glyph. Payload tri-state (events.ts): true ✓, false ⚠, and
 * null = the core cannot observe that grant yet (mic/screen today) → '…',
 * never a red ⚠ for a permission macOS may well have granted. */
const glyph = (granted: boolean | null): string => (granted === null ? '…' : granted ? '✓' : '⚠');

/** One ladder row: status dot + label/hint + the action button the caller
 * chooses (Grant / Open Settings / Later). */
function Row(props: {
  perm: 'mic' | 'accessibility' | 'screen';
  label: string;
  hint: string;
  granted: boolean | null;
  /** "Later" view-only dim; a granted row un-dims (old --deferred/--ok pair). */
  deferred?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const ok = props.granted === true;
  // Hairline card row; "Later" halves its opacity until perms:changed reports
  // the grant (deferred && !ok reproduces the old --deferred + --ok cascade).
  const cls =
    'flex items-center gap-3.5 rounded-card border border-stroke px-4 py-3' +
    (props.deferred && !ok ? ' opacity-50' : '');
  return (
    <li className={cls} data-perm={props.perm}>
      {/* ⚠/… stay danger-red until the core's snapshot says granted (→ green). */}
      <span
        className={`w-5 text-center ${ok ? 'text-success' : 'text-danger'}`}
        aria-hidden="true"
      >
        {glyph(props.granted)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="type-caption">{props.label}</span>
        <span className="type-hint">{props.hint}</span>
      </span>
      {props.children}
    </li>
  );
}

// TODO(perm-deeplink): v1 routes to the hub's permissions page. The real fix is
// core-owned deep links to the exact System Settings pane per row, re-verified
// on every foreground return (report Flow A) — a core concern, not a view one.
const toPermsPage = (): void => void openHub('perms'); // hub route key

/** Step 2 panel; re-renders whenever a grant flips. */
export function PermissionLadder({ active }: { active: boolean }): React.JSX.Element {
  const perms = usePerms();
  // "Later" is a pure view dismissal — screen capture is optional. The core
  // keeps broadcasting perms:changed, so the row un-dims by itself if granted.
  const [screenDeferred, setScreenDeferred] = useState(false);

  // Before the first perms:changed lands, show the old markup's resting ⚠
  // (not '…'): the core broadcasts a snapshot promptly, and ⚠ is what this
  // window has always shown at t=0 — zero visual diff with the vanilla page.
  const mic = perms ? perms.mic : false;
  const accessibility = perms ? perms.accessibility : false;
  const screen = perms ? perms.screen : false;

  return (
    <section className={stepClass(active)} data-step="1">
      <h2 className={STEP_TITLE}>Three permissions</h2>
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        <Row perm="mic" label="Microphone" hint="so Vox can hear you" granted={mic}>
          <button className={`${BTN} type-button`} onClick={toPermsPage}>
            Grant
          </button>
        </Row>
        <Row
          perm="accessibility"
          label="Accessibility"
          hint="so Vox can type and click for you"
          granted={accessibility}
        >
          <button className={`${BTN} type-button`} onClick={toPermsPage}>
            Open Settings
          </button>
        </Row>
        <Row
          perm="screen"
          label="Screen"
          hint="so Vox can see what you see · optional"
          granted={screen}
          deferred={screenDeferred}
        >
          <button className={`${BTN} type-button`} onClick={() => setScreenDeferred(true)}>
            Later
          </button>
        </Row>
      </ul>
    </section>
  );
}
