import { useId, useState } from "react";
import type { FontCatalogState } from "../../runtime/useFontCatalog.js";
const LIMIT = 50;
/**
 * Family combobox over the native font catalog. Only catalog families can be chosen; when the
 * catalog is unavailable a typed name is accepted on Enter (bundled/default fonts still load).
 * `value` is null for a mixed selection.
 */
export function FontFamilyPicker({
  value,
  catalog,
  disabled,
  onOpen,
  onSelect,
  label = "Font family",
  placeholder = "Mixed",
  maxLength,
}: {
  value: string | null;
  catalog: FontCatalogState;
  disabled: boolean;
  onOpen?: () => void;
  onSelect: (family: string) => void;
  label?: string;
  placeholder?: string;
  maxLength?: number;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const listId = useId();
  const open = query !== null;
  const needle = (query ?? "").trim().toLowerCase();
  const matches =
    catalog.status === "ready"
      ? catalog.families
          .map((family) => family.family)
          .filter((family) => family.toLowerCase().includes(needle))
          .slice(0, LIMIT)
      : [];
  const pick = (family: string) => {
    setQuery(null);
    onSelect(family);
  };
  const startSearch = () => {
    setQuery("");
    onOpen?.();
  };
  return (
    <div className="relative">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        disabled={disabled}
        value={open ? (query ?? "") : (value ?? "")}
        placeholder={value ?? placeholder}
        maxLength={maxLength}
        onFocus={startSearch}
        onClick={() => { if (!open) startSearch(); }}
        onBlur={() => setQuery(null)}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setQuery(null);
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            const typed = (query ?? "").trim();
            if (!typed) return;
            const first = matches[0];
            if (first) pick(first);
            else if (catalog.status === "unavailable") pick(typed);
          }
        }}
        className="h-7 w-full rounded-sm bg-muted px-2 type-caption text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40"
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Font families"
          onMouseDown={(event) => event.preventDefault()}
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-48 overflow-auto rounded-card border border-border bg-floating-panel p-1 shadow-floating"
        >
          {catalog.status === "loading" && (
            <li className="px-2 py-1 type-caption text-muted-foreground">Loading fonts</li>
          )}
          {catalog.status === "unavailable" && (
            <li className="px-2 py-1 type-caption text-muted-foreground">
              Fonts are unavailable. Type a name and press Enter.
            </li>
          )}
          {catalog.status === "ready" && !matches.length && (
            <li className="px-2 py-1 type-caption text-muted-foreground">No matching fonts</li>
          )}
          {matches.map((family) => (
            <li key={family} role="option" aria-selected={family === value}>
              <button
                type="button"
                title={family}
                onClick={() => pick(family)}
                className="h-7 w-full truncate rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) interactive-surface"
              >
                {family}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
