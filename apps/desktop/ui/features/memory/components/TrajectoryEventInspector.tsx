import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, CopyGlyph } from '../../../components/icons/index.js';

export interface TrajectoryEventInspectorProps {
  kind: string;
  rawPayload: string;
  parsedJson: Record<string, unknown> | null;
  resultSummary?: string | null;
}

function inspectorTitle(kind: string): string {
  const titles: Record<string, string> = {
    tool_call: 'Tool call arguments', tool_result: 'Tool output', user: 'User prompt',
    developer: 'Developer instructions', assistant: 'Assistant response',
  };
  return titles[kind] ?? 'Activity details';
}

function CopyButton({ text }: { text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const handleCopy = (event: React.MouseEvent) => {
    event.stopPropagation();
    void navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  };

  return (
    <button type="button" onClick={handleCopy} aria-label={copied ? 'Copied' : 'Copy payload'} className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground interactive-surface hover:text-foreground transition-colors">
      <Icon icon={copied ? CheckGlyph : CopyGlyph} size="xsm" color="inherit" />
      <span>{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

export function TrajectoryEventInspector({
  kind, rawPayload, parsedJson, resultSummary,
}: TrajectoryEventInspectorProps): React.JSX.Element {
  return (
    <div className="mt-2.5 flex flex-col gap-2 rounded-sm border border-border bg-card p-3 shadow-inset-hairline">
      <div className="flex items-center justify-between type-hint normal-case tracking-normal font-medium text-muted-foreground">
        <span>{inspectorTitle(kind)}</span>
        {rawPayload ? <CopyButton text={rawPayload} /> : null}
      </div>
      {rawPayload ? (
        <pre className="max-h-[340px] overflow-auto rounded-sm border border-border/60 bg-sidebar p-3 font-mono text-[11px] leading-relaxed text-foreground/90 whitespace-pre-wrap break-words select-text">
          {parsedJson ? JSON.stringify(parsedJson, null, 2) : rawPayload}
        </pre>
      ) : <p className="py-1 type-caption italic text-muted-foreground">No safe content was retained for this activity.</p>}
      {resultSummary && resultSummary !== rawPayload ? (
        <div className="mt-1 flex flex-col gap-1 border-t border-border/40 pt-2">
          <span className="type-hint normal-case tracking-normal font-medium text-muted-foreground">Summary</span>
          <p className="type-caption font-mono text-[11.5px] text-foreground/85">{resultSummary}</p>
        </div>
      ) : null}
    </div>
  );
}
