/** Layout-stable skeleton for an archived Plan while its cloud record loads. */
export function PlanSkeleton(): React.JSX.Element {
  return <main className="flex h-full min-h-0 flex-col motion-safe:animate-pulse">
    <p role="status" className="sr-only">Loading plan</p>
    <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4"><div className="flex items-center gap-1.5"><div className="h-[9px] w-20 rounded-pill bg-muted" /><div className="h-[9px] w-1 rounded-pill bg-muted opacity-50" /><div className="h-[9px] w-14 rounded-pill bg-muted" /></div><div className="ml-auto flex items-center gap-1"><div className="h-7 w-[54px] rounded-compact-control bg-muted opacity-70" /><div className="h-7 w-[68px] rounded-compact-control bg-muted opacity-70" /><div className="h-7 w-[62px] rounded-compact-control bg-muted" /></div></header>
      <div className="min-h-0 flex-1 overflow-hidden px-8"><div className="mx-auto flex w-full flex-col pt-4" style={{ maxWidth: 960 }}><div className="mx-auto w-full max-w-[680px]"><div className="h-[26px] w-[62%] rounded-pill bg-muted" /><Placeholder widths={[100, 96, 71]} className="mt-8" /><div className="mt-[30px] h-[18px] w-[28%] rounded-pill bg-muted" /><Placeholder widths={[98, 100, 88, 54]} className="mt-3.5" /><div className="mt-[30px] h-[18px] w-[34%] rounded-pill bg-muted" /><Placeholder widths={[93, 100, 66]} className="mt-3.5" /></div></div></div>
    </div>
  </main>;
}

function Placeholder({ widths, className }: { widths: number[]; className: string }): React.JSX.Element {
  return <div className={`flex flex-col gap-2.5 ${className}`}>{widths.map((width, index) => <div key={index} style={{ width: `${width}%` }} className="h-[9px] rounded-pill bg-muted" />)}</div>;
}
