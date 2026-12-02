import { SettingsButton } from '../../primitives/public.js';

interface RouteConflictNoticeProps {
  onAdoptSaved: () => void;
  onKeepDraft: () => void;
}

/** Shown when a background reload delivers a different saved role/route while the editor is dirty. */
export function RouteConflictNotice({
  onAdoptSaved,
  onKeepDraft,
}: RouteConflictNoticeProps): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-warning/40 bg-warning/10 px-2.5 py-2">
      <p className="type-hint normal-case tracking-normal text-warning">
        A saved route loaded while you were editing. Adopt the saved route or confirm keeping your draft before saving.
      </p>
      <div className="flex items-center gap-1.5">
        <SettingsButton label="Use saved route" variant="secondary" onClick={onAdoptSaved} />
        <SettingsButton label="Keep draft" variant="quiet" onClick={onKeepDraft} />
      </div>
    </div>
  );
}
