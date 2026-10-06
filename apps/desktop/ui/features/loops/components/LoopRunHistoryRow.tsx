import {useState} from 'react';
import type {LoopRun} from '../model/loop-run.js';
import {formatDuration,formatMoment} from '../model/loop-time-formatters.js';

function result(run:LoopRun):string {
 if(run.verdict==='achieved')return 'Achieved';
 if(run.phase==='needs_human'||run.outcome==='failed'||run.verdict==='blocked')return 'Needs you';
 if(['queued','preparing','running'].includes(run.phase))return 'Working';
 if(run.verdict==='continue')return 'Continued';
 if(run.outcome==='time_limit_exceeded')return 'Time limit reached';
 if(run.outcome==='stopped')return 'Stopped';
 return 'Finished';
}
export function LoopRunHistoryRow({run,onOpenRun}:{run:LoopRun;onOpenRun?:(id:string)=>void}):React.JSX.Element {
 const [expanded,setExpanded]=useState(false);
 const detailsId=`run-history-${run.id}`;
 return <li>
  <button type="button" aria-expanded={expanded} aria-controls={detailsId} onClick={()=>setExpanded(!expanded)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-[12px] text-foreground hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
   <span aria-hidden="true" className="text-muted-foreground">{expanded?'⌄':'›'}</span>
   <span className="shrink-0 font-medium">Run #{run.attemptNo}</span>
   <span className="min-w-0 flex-1 truncate">{run.summary??run.briefSnapshot}</span>
   <span className="shrink-0 rounded-sm border border-border bg-muted/30 px-2 py-0.5 text-[11px] text-muted-foreground">{result(run)}</span>
  </button>
  {expanded&&<div id={detailsId} className="space-y-3 border-t border-border/60 px-4 py-3 text-[12px]">
   {run.summary&&<p className="whitespace-pre-wrap text-foreground">{run.summary}</p>}
   <div><p className="mb-1 text-[11px] text-muted-foreground">Goal for this Run</p><p className="whitespace-pre-wrap text-foreground">{run.briefSnapshot}</p></div>
   <dl className="flex flex-wrap gap-x-6 gap-y-2 text-muted-foreground">
    <div><dt>Started</dt><dd>{formatMoment(run.startedAtMs)}</dd></div>
    <div><dt>Ended</dt><dd>{formatMoment(run.endedAtMs)}</dd></div>
    <div><dt>Time limit</dt><dd>{formatDuration(run.maxRunSeconds)}</dd></div>
   </dl>
   {onOpenRun&&<button type="button" onClick={()=>onOpenRun(run.id)} className="rounded-sm text-primary underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring">Open Run</button>}
  </div>}
 </li>;
}
