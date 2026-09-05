/**
 * What the plan surface shows while it is loading.
 *
 * A centred spinner says "something is happening" and nothing else. It also
 * lies about geometry: the page is empty, then a full layout snaps into place,
 * and the eye has to find its bearings twice.
 *
 * This draws the layout that is arriving, at the measurements it will arrive
 * at - same 52px header, same 16px top inset, same 680px prose measure inside
 * the 960px lane, same rail width. When the real content lands, text replaces
 * placeholder in place and nothing moves.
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

/** A `label` / `value` placeholder row, on the rail's own label column. */
function RailRow({ value }: { value: number }): React.JSX.Element {
  return (
    <div className="flex min-h-[26px] items-center gap-2">
      <div className="h-[9px] w-[42px] shrink-0 rounded-pill bg-muted opacity-70" />
      <div style={{ width: `${value}%` }} className="h-[9px] rounded-pill bg-muted" />
    </div>
  );
}

/** A collapsed rail group header, matching `PlanRailGroup`'s 36px row. */
function RailGroupHeader({ width }: { width: number }): React.JSX.Element {
  return (
    <div className="flex h-9 items-center gap-1.5 border-b border-border px-3">
      <div className="size-3 shrink-0 rounded-compact-control bg-muted opacity-70" />
      <div style={{ width }} className="h-[9px] rounded-pill bg-muted" />
    </div>
  );
}

export function PlanSkeleton(): React.JSX.Element {
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] min-[980px]:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_340px]">
      {/* One announcement for the whole surface. */}
      <p role="status" className="sr-only">Loading plan</p>

      <main aria-hidden="true" className="flex min-h-0 flex-col motion-safe:animate-pulse">
        {/* Header: the same 52px band, with the breadcrumb and action cluster
            where they will be, so the top edge does not shift. */}
        <header className="grid h-[52px] shrink-0 grid-cols-[minmax(0,1fr)_auto] content-center gap-x-3 px-5">
          <div className="flex items-center gap-1.5">
            <div className="h-[9px] w-20 rounded-pill bg-muted" />
            <div className="h-[9px] w-1 rounded-pill bg-muted opacity-50" />
            <div className="h-[9px] w-14 rounded-pill bg-muted" />
          </div>
          <div className="flex items-center gap-1">
            {/* Mode toggle, Confirm, Run: the cluster the plan arrives with. */}
            <div className="h-7 w-[60px] rounded-pill bg-muted opacity-70" />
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
      </main>

      <aside
        aria-hidden="true"
        className="flex min-h-0 flex-col border-l border-border bg-sidebar/45 max-[979px]:hidden motion-safe:animate-pulse"
      >
        {/* Properties, open, matching the group that opens by default. */}
        <RailGroupHeader width={64} />
        <div className="px-3 pb-3 pt-1">
          <RailRow value={54} />
          <RailRow value={38} />
          <RailRow value={62} />
          <RailRow value={44} />

          {/* Contents, at the subsection rhythm. */}
          <div className="mt-3.5">
            <div className="mb-1 flex h-4 items-center">
              <div className="h-[9px] w-[52px] rounded-pill bg-muted opacity-70" />
            </div>
            <div className="flex flex-col gap-2 py-1">
              {[74, 58, 66, 48, 62].map((width, index) => (
                <Line key={index} width={width} />
              ))}
            </div>
          </div>
        </div>

        {/* The two collapsed groups below, which cost one header row each. */}
        <RailGroupHeader width={62} />
        <RailGroupHeader width={70} />
      </aside>
    </div>
  );
}
