import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { XGlyph } from '../../../../components/icons/index.js';
import { CompactIconAction, UnifiedDiffView } from './SourceControlControls.js';

export function CommitPatchCard({
  id,
  oid,
  patch,
  patchError,
  onClose,
}: {
  id: string;
  oid: string;
  patch: string | null;
  patchError: boolean;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <div
      id={id}
      className="mx-2.5 mb-2 overflow-hidden rounded-compact-control border border-border bg-card shadow-inset-hairline"
    >
      <div className="flex h-7 items-center justify-between gap-2 border-b border-border bg-muted/30 px-2">
        <code className="font-mono type-micro text-foreground">{oid.slice(0, 7)}</code>
        <CompactIconAction label="Close patch" icon={XGlyph} onClick={onClose} />
      </div>
      {patchError ? (
        <>
          <ErrorNotice
            title="Couldn't load this commit"
            description="Choose the commit again to try again."
          />
          <p className="px-2 py-2 text-xs text-muted-foreground">Unavailable</p>
        </>
      ) : patch === null ? (
        <p role="status" className="px-2 py-2 text-xs text-muted-foreground">
          Loading patch...
        </p>
      ) : (
        <UnifiedDiffView patch={patch} />
      )}
    </div>
  );
}
