import { useState } from "react";
import type { Color, Variable } from "@exec-studio/scene-graph";
import { colorToCSS } from "@exec-studio/scene-graph/color";
import { ChromeButton } from "../chrome/ChromeButton.js";
/** Document COLOR variables: pick one to bind, detach the current one, or create one from this color. */
export function VariableBindingPicker({
  variables,
  collectionName,
  resolve,
  selectedId,
  disabled,
  onSelect,
  onDetach,
  onCreate,
  onClose,
}: {
  variables: readonly Variable[];
  collectionName: (variable: Variable) => string;
  resolve: (id: string) => Color | undefined;
  selectedId: string | null;
  disabled: boolean;
  onSelect: (id: string) => void;
  onDetach: () => void;
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = variables.filter((variable) =>
    variable.name.toLowerCase().includes(needle),
  );
  return (
    <section
      aria-label="Color variables"
      className="absolute right-0 top-full z-30 mt-1 w-60 space-y-2 rounded-card border border-border bg-floating-panel p-3 shadow-floating"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <input
        aria-label="Search color variables"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search variables"
        className="h-7 w-full rounded-sm bg-muted px-2 type-caption outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      />
      <ul className="max-h-40 space-y-0.5 overflow-auto">
        {visible.map((variable) => {
          const color = resolve(variable.id);
          return (
            <li key={variable.id}>
              <button
                type="button"
                title={variable.name}
                aria-pressed={variable.id === selectedId}
                disabled={disabled}
                onClick={() => onSelect(variable.id)}
                className="flex h-7 w-full items-center gap-2 rounded-sm px-1 text-left type-caption transition-colors duration-(--duration-fast) interactive-surface aria-pressed:bg-accent disabled:opacity-40"
              >
                <span
                  className="size-4 shrink-0 rounded-compact-control border border-border"
                  style={color ? { background: colorToCSS(color) } : undefined}
                />
                <span className="min-w-0 flex-1 truncate">{variable.name}</span>
                <span className="truncate type-caption text-muted-foreground">
                  {collectionName(variable)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {!visible.length && (
        <p className="type-caption text-muted-foreground">No color variables.</p>
      )}
      <div className="flex gap-1">
        <input
          aria-label="New variable name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="New variable"
          className="h-7 min-w-0 flex-1 rounded-sm bg-muted px-2 type-caption outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        />
        <ChromeButton tooltip="Create" disabled={disabled} onClick={() => onCreate(name)}>
          Create
        </ChromeButton>
      </div>
      <div className="flex justify-end gap-1">
        {selectedId && (
          <ChromeButton tooltip="Detach" disabled={disabled} onClick={onDetach}>
            Detach
          </ChromeButton>
        )}
        <ChromeButton tooltip="Close" onClick={onClose}>Close</ChromeButton>
      </div>
    </section>
  );
}
