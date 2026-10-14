import type { BrowserHistoryEntry } from '../../../../platform/tauri/browser-data.js';

interface AddressSuggestionsProps {
  items: BrowserHistoryEntry[];
  highlighted: number;
  onPick: (url: string) => void;
}

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}

/** History matches under the address bar. Rows keep focus in the field. */
export function AddressSuggestions({ items, highlighted, onPick }: AddressSuggestionsProps): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <ul
      role="listbox"
      aria-label="Suggestions from history"
      className="absolute inset-x-0 top-7.5 z-50 overflow-hidden rounded-card border border-border bg-popover py-1 text-[12px] shadow-floating"
    >
      {items.map((item, index) => (
        <li
          key={item.url}
          role="option"
          aria-selected={index === highlighted}
          // mousedown, not click: the field would blur (and clear this list) first.
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(item.url);
          }}
          className={`flex min-w-0 cursor-default items-baseline gap-2 px-2.5 py-1 ${
            index === highlighted ? 'bg-accent' : 'interactive-surface'
          }`}
        >
          <span className="max-w-3/5 shrink-0 truncate text-foreground">{item.title || shortUrl(item.url)}</span>
          <span className="min-w-0 truncate text-[11px] text-muted-foreground">{shortUrl(item.url)}</span>
        </li>
      ))}
    </ul>
  );
}
