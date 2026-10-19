import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { SemanticToken, type SemanticTokenTone } from '../../../components/SemanticToken.js';
import { PriorityUrgentGlyph } from '../../../components/icons/index.js';
import type { ProcessingTone, ProcessingView } from '../model/processing-view.js';

const TONES: Readonly<Record<ProcessingTone, SemanticTokenTone>> = {
  gray: 'neutral',
  yellow: 'warning',
  green: 'success',
  red: 'danger',
};

export interface ProcessingTokenProps {
  view: ProcessingView;
  /** Put the message in a tooltip, for places too tight to print it. */
  explain?: boolean;
}

/** The one badge for a chat's processing state, identical on every screen. */
export function ProcessingToken({ view, explain = false }: ProcessingTokenProps): React.JSX.Element {
  const token = (
    <SemanticToken
      tone={TONES[view.tone]}
      label={view.label}
      icon={view.tone === 'red' ? <Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" /> : undefined}
      className="shrink-0"
    />
  );
  if (!explain || !view.message) return <span className="inline-flex shrink-0">{token}</span>;
  return (
    <Tooltip content={view.message} hasHoverIndication={false}>
      <span tabIndex={0} className="inline-flex shrink-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{token}</span>
    </Tooltip>
  );
}
