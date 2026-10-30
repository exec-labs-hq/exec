import { SemanticToken } from '../../../components/SemanticToken.js';

/** The row action that turns an on-the-fly worker into a reusable role. */
export function SaveAsRoleMenuItem({
  saved,
  onSelect,
}: {
  saved: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  if (saved) {
    return <SemanticToken tone="success" label="Saved" className="shrink-0" />;
  }
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      className="shrink-0 rounded-sm opacity-0 transition-opacity duration-(--duration-fast) focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 group-hover/tree-row:opacity-100"
    >
      <SemanticToken label="Save as role" />
    </button>
  );
}
