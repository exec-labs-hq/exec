/**
 * What the plan surface shows while it is loading.
 *
 * A centred spinner says "something is happening" and nothing else. It also
 * lies about geometry: the page is empty, then a full layout snaps into place,
 * and the eye has to find its bearings twice.
 *
 * This draws the layout that is arriving, at the measurements it will arrive
 * at - same 44px command bar, same 16px top inset, and same 680px prose measure
 * inside the 960px lane. A plan opens rendered, so the bar carries only the
 * breadcrumb and the action cluster. The workspace right sidebar owns its own
 * stable width. When the real content lands, text replaces placeholder in place
 * and nothing moves.
 *
 * Three details keep it from looking like a loading screen:
 *
 *   - line widths vary, because uniform bars read as a chart, not as prose
 *   - the pulse is `motion-safe` only, so a reduced-motion preference gets a
 *     calm static layout rather than a throbbing one
 *   - it is `aria-hidden` behind one polite status message, because a screen
 *     reader needs "Loading plan", not forty empty boxes
 */
import { BLOCK_LANE_WIDTH } from "../../editor/canvas/index.js";

/** One placeholder line of text. `width` is a percentage of the measure. */
function Line({ width, className = "" }: { width: number; className?: string }): React.JSX.Element {
  return (
    <div
      style={{ width: `${width}%` }}
      className={`h-[9px] rounded-pill bg-muted ${className}`}
    />
  );
}

/** A placeholder paragraph. The last line is short, the way prose ends. */
function Paragraph({ widths }: { widths: number[] }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2.5">
      {widths.map((width, index) => (
        <Line key={index} width={width} />
      ))}
    </div>
  );
}

export function PlanSkeleton(): React.JSX.Element {
  return (
    <main className="flex h-full min-h-0 flex-col motion-safe:animate-pulse">
      {/* One announcement for the whole surface. */}
      <p role="status" className="sr-only">Loading plan</p>

      <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col">
        {/* Header: the same 44px command bar, breadcrumb left and the Edit /
            Confirm / Run cluster right, so the top edge does not shift. */}
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
          <div className="flex items-center gap-1.5">
            <div className="h-[9px] w-20 rounded-pill bg-muted" />
            <div className="h-[9px] w-1 rounded-pill bg-muted opacity-50" />
            <div className="h-[9px] w-14 rounded-pill bg-muted" />
          </div>
          <div className="ml-auto flex items-center gap-1">
            {/* Edit, Confirm, Run: the cluster the plan arrives with. */}
            <div className="h-7 w-[54px] rounded-compact-control bg-muted opacity-70" />
            <div className="h-7 w-[68px] rounded-compact-control bg-muted opacity-70" />
            <div className="h-7 w-[62px] rounded-compact-control bg-muted" />
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-hidden px-8">
          <div
            className="mx-auto flex w-full flex-col pt-4"
            style={{ maxWidth: BLOCK_LANE_WIDTH }}
          >
            {/* The prose measure, not the block lane: placeholder text has to
                sit exactly where real text will. */}
            <div className="mx-auto w-full max-w-[680px]">
              {/* Title, at the H1 height it will occupy. */}
              <div className="h-[26px] w-[62%] rounded-pill bg-muted" />

              <div className="mt-8">
                <Paragraph widths={[100, 96, 71]} />
              </div>

              {/* Section heading, at the H2 height, with its own margin above. */}
              <div className="mt-[30px] h-[18px] w-[28%] rounded-pill bg-muted" />
              <div className="mt-3.5">
                <Paragraph widths={[98, 100, 88, 54]} />
              </div>

              <div className="mt-[30px] h-[18px] w-[34%] rounded-pill bg-muted" />
              <div className="mt-3.5">
                <Paragraph widths={[93, 100, 66]} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
