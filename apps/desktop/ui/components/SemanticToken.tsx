import type { ReactNode } from 'react';
import { Token, type TokenColor, type TokenSize } from '@astryxdesign/core/Token';

/**
 * Canonical semantic token tones across Exec Console.
 *
 * Feature code expresses semantic intent via `SemanticTokenTone` rather than
 * picking raw palette colors (`cyan`, `orange`, `purple`, `pink`).
 *
 * - `neutral` (`gray`): Context (project/branch), counts, saved/resting state, idle/queued/stopped.
 * - `active`  (`blue`): In-progress work (`Working`, `Waiting`, `Starting`).
 * - `success` (`green`): Completed outcome or high confidence (`Done`, `Reviewed`, `High`).
 * - `warning` (`yellow`): Uncommitted work (`Draft`, `Modified`), needs review (`Review`), or medium confidence.
 * - `danger`  (`red`): Terminal error or failed execution (`Failed`, `Error`).
 */
export type SemanticTokenTone = 'neutral' | 'active' | 'success' | 'warning' | 'danger';

export const SEMANTIC_TOKEN_COLOR: Readonly<Record<SemanticTokenTone, TokenColor>> = {
  neutral: 'gray',
  active: 'blue',
  success: 'green',
  warning: 'yellow',
  danger: 'red',
};

export function semanticTokenColor(tone: SemanticTokenTone): TokenColor {
  return SEMANTIC_TOKEN_COLOR[tone];
}

export interface SemanticTokenProps {
  tone?: SemanticTokenTone;
  size?: TokenSize;
  label: string;
  icon?: ReactNode;
  description?: string;
  className?: string;
}

export function SemanticToken({
  tone = 'neutral',
  size = 'sm',
  label,
  icon,
  description,
  className,
}: SemanticTokenProps): React.JSX.Element {
  return (
    <Token
      size={size}
      color={SEMANTIC_TOKEN_COLOR[tone]}
      label={label}
      icon={icon}
      description={description}
      className={className}
    />
  );
}
