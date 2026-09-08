/**
 * The one thing the center pane shows when it is not showing a document.
 *
 * Loading, failing, unsupported, changed and missing are all this component.
 * They are the same shape because they are the same moment from the person's
 * side: they asked to read something and are not reading it yet.
 *
 * Three deliberate constraints, each of which is a thing this does *not* do:
 *
 *   - No tile, card, border or shadow behind the glyph. A card implies an
 *     object you can act on. This is a sentence.
 *   - No file size, path or timestamp. Someone who just clicked a file does not
 *     need it read back to them, and a metadata table turns a calm message into
 *     a form.
 *   - At most one action. Two equal buttons is a decision the person did not
 *     ask to make; anything secondary belongs in the surrounding chrome.
 *
 * The column reserves its height in every state, so switching between states
 * never moves the glyph. That is what makes the layout invariant testable rather
 * than a matter of opinion.
 */
import type { LucideIcon } from 'lucide-react';
import { Loader2 } from 'lucide-react';
import type { DocumentMessageCopy } from './document-messages.js';

/**
 * The fixed height of the message column, sized for the tallest state: a glyph,
 * a two-line title, a body line and an action.
 */
const COLUMN_HEIGHT = 232;

/**
 * Where the glyph sits inside that column.
 *
 * The column is a fixed height and its contents are anchored to the top, rather
 * than centred. Centring looks equivalent and is not: a state with a two-line
 * title is taller than one with a single line, so centring pushes the glyph
 * upward by half the difference. Switching between states then jogs the glyph
 * several pixels, which is precisely the flinch this surface should never cause,
 * and it is most visible on the transition people see most, loading to loaded.
 *
 * Anchoring instead means the glyph is at the same coordinate in every state and
 * only the text below it changes length. The offset is chosen so a typical
 * message reads as optically centred within the column.
 */
const GLYPH_OFFSET = 40;

export function DocumentMessage({
  copy,
  glyph,
  busy = false,
  actionLabel,
  onAction,
}: {
  copy: DocumentMessageCopy;
  /** The document family, or a spinner while work is in flight. */
  glyph: LucideIcon;
  /** Turns the glyph into a spinner and marks the region as a live status. */
  busy?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}): React.JSX.Element {
  const Glyph = busy ? Loader2 : glyph;
  const showAction = copy.action !== 'none' && actionLabel !== undefined && onAction !== undefined;

  return (
    <div className="grid h-full place-items-center px-6">
      <div
        className="flex w-full max-w-[320px] flex-col items-center text-center"
        style={{ height: COLUMN_HEIGHT, justifyContent: 'flex-start', paddingTop: GLYPH_OFFSET }}
      >
        <Glyph
          size={28}
          strokeWidth={1.5}
          aria-hidden
          className={busy ? 'animate-spin text-muted-foreground' : 'text-muted-foreground'}
        />

        {/*
          Text only, with the action outside it. A live region that contains a
          button re-announces the button every time the status changes, which
          turns one state change into a burst of speech.
        */}
        <div
          className="mt-4 flex flex-col items-center gap-1.5"
          role={busy ? 'status' : undefined}
          aria-live={busy ? 'polite' : undefined}
        >
          {/*
            Balanced wrapping so a two-line title splits into two even lines
            rather than a long line and one orphaned word. Set as a property
            because the equivalent utility class is indistinguishable from a
            colour utility to the design-system guard.
          */}
          <p className="type-message font-medium text-foreground" style={{ textWrap: 'balance' }}>
            {copy.title}
          </p>
          {copy.body ? <p className="type-caption text-muted-foreground">{copy.body}</p> : null}
        </div>

        {/*
          A quiet control, but unmistakably a control. An earlier version was
          bare text that only revealed itself on hover, which is fine for a
          secondary path and wrong here: this is the single thing the person can
          do about the situation, and an affordance they have to discover by
          accident is not an affordance.
        */}
        {showAction ? (
          <button
            type="button"
            onClick={onAction}
            className="mt-5 rounded-compact-control border border-border px-3 py-1.5 type-caption text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Kept beside the component so a new state cannot forget to reserve height. */
export const DOCUMENT_MESSAGE_HEIGHT = COLUMN_HEIGHT;

export type { LucideIcon };
