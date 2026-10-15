import { useState } from 'react';
import type { CanvasPerformanceProbe } from '../runtime/canvas-performance-probe.js';
import type { PerformanceSnapshot } from '../model/canvas-performance.js';
import { ChromeButton } from './chrome/ChromeButton.js';

declare const __EXEC_CANVAS_PERFORMANCE_QA__: boolean;

/** Temporary opt-in diagnostic UI; emits only a bounded numeric diagnostic report. */
export function CanvasPerformanceQa({ probe, snapshot, qaWidth = null, onQaWidth }: {
  probe: Pick<CanvasPerformanceProbe, 'start' | 'cancel' | 'serialize'>; snapshot: PerformanceSnapshot;
  qaWidth?: 680 | 440 | null;
  onQaWidth?: (width: 680 | 440 | null) => void;
}) {
  const [copyStatus, setCopyStatus] = useState('');
  if (typeof __EXEC_CANVAS_PERFORMANCE_QA__ === 'undefined' || !__EXEC_CANVAS_PERFORMANCE_QA__) return null;
  const last = snapshot.report.samples.at(-1);
  const busy = snapshot.state === 'sampling';
  const unavailable = snapshot.state === 'retired' || qaWidth !== null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(probe.serialize());
      setCopyStatus('Report copied.');
    } catch { setCopyStatus('Report could not be copied.'); }
  };
  return <aside aria-label="Canvas performance QA" className="absolute bottom-24 left-4 z-50 max-w-sm rounded-card border border-border bg-card p-2 text-card-foreground shadow-panel">
    <p className="type-caption">Canvas QA measurement</p>
    <div className="flex flex-wrap gap-1">
      <ChromeButton tooltip="Pan" disabled={busy || unavailable} onClick={() => probe.start('pan')}>Measure pan</ChromeButton>
      <ChromeButton tooltip="Zoom" disabled={busy || unavailable} onClick={() => probe.start('zoom')}>Measure zoom</ChromeButton>
      <ChromeButton tooltip="Cancel" disabled={!busy} onClick={probe.cancel}>Cancel</ChromeButton>
      <ChromeButton tooltip="Copy" disabled={busy} onClick={() => void copy()}>Copy report</ChromeButton>
    </div>
    <p role="status" className="type-caption text-muted-foreground">
      {busy ? 'Measuring for five seconds.' : snapshot.state === 'refused'
        ? 'Open a ready performance fixture before measuring.'
        : last ? `${last.presentations} frames, ${last.fps.toFixed(3)} fps (${last.passes ? 'passed' : 'failed'}).`
        : 'Ready for a fixed sample.'}
    </p>
    {onQaWidth && <div className="flex flex-wrap gap-1">
      <ChromeButton tooltip="Wide" disabled={busy} onClick={() => onQaWidth(680)}>Width 680</ChromeButton>
      <ChromeButton tooltip="Narrow" disabled={busy} onClick={() => onQaWidth(440)}>Width 440</ChromeButton>
      <ChromeButton tooltip="Reset" disabled={busy || qaWidth === null} onClick={() => onQaWidth(null)}>Restore width</ChromeButton>
    </div>}
    {copyStatus && <p role="status" className="type-caption text-muted-foreground">{copyStatus}</p>}
  </aside>;
}
