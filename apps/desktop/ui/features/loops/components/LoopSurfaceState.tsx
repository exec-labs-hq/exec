import { Tooltip } from '@astryxdesign/core/Tooltip';

import { SemanticToken, type SemanticTokenTone } from '../../../components/SemanticToken.js';

export const SECTION_LABEL = 'text-[11.5px] font-medium text-muted-foreground';

export function StatePill({
  tone,
  label,
  title,
}: {
  tone: SemanticTokenTone;
  label: string;
  title?: string;
}): React.JSX.Element {
  const pill = <SemanticToken tone={tone} label={label} className="shrink-0 font-medium" />;
  if (!title) return pill;
  return (
    <Tooltip content={title} hasHoverIndication={false}>
      <span className="inline-flex shrink-0">{pill}</span>
    </Tooltip>
  );
}

export function Dot(): React.JSX.Element {
  return <span className="px-1 text-muted-foreground/30 font-normal">/</span>;
}

export function SectionHeading({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="mb-2.5 flex items-center justify-between gap-4">
      <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-foreground">{title}</h2>
      {children}
    </div>
  );
}

export function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      <p className={SECTION_LABEL}>{label}</p>
      <div className="mt-1 truncate text-[12.5px] text-foreground">{children}</div>
    </div>
  );
}
