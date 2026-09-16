import { middleTruncate } from './review-rail-model.js';

/** Per-submission disclosure for native-identified sensitive saved paths. */
export function WorkspaceReviewSecretPathWarning({ paths, onCancel, onContinue }: {
  paths: readonly string[];
  onCancel: () => void;
  onContinue: () => void;
}): React.JSX.Element {
  return <div role="dialog" aria-label="Some tracked files may contain secrets" className="rounded-card border border-warning/40 bg-card p-3">
    <p className="type-caption font-medium text-foreground">Some tracked files may contain secrets</p>
    <ul className="mt-1.5 flex flex-col gap-0.5">{paths.map((path) => <li key={path} title={path} className="truncate font-mono type-micro text-muted-foreground">{middleTruncate(path)}</li>)}</ul>
    <p className="mt-1.5 type-micro leading-[1.5] text-muted-foreground">These files will be shared with the selected providers if you continue.</p>
    <div className="mt-2.5 flex items-center justify-end gap-1.5">
      <button type="button" onClick={onCancel} className="h-7 rounded-compact-control px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Cancel</button>
      <button type="button" data-autofocus="true" onClick={onContinue} className="h-7 rounded-compact-control border border-border px-2 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Review anyway</button>
    </div>
  </div>;
}
