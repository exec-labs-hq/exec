import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { CheckGlyph, CopyGlyph } from '../../../components/icons/index.js';
import { useCopyFeedback } from '../../conversations/transcript/public.js';
import { MarkdownPreview } from '../../workspace/public.js';
import { LoopCardGroup } from './LoopCardGroup.js';

/** What the Run produced: the agent's own report when there is one, otherwise a plain statement of how it ended. */
export function LoopRunResult({
  title,
  report,
  fallback,
}: {
  title: string;
  report: string | null;
  fallback: string;
}): React.JSX.Element {
  const { copied, copy } = useCopyFeedback(report ?? '');
  return (
    <LoopCardGroup
      title={title}
      action={report ? (
        <Button
          label={copied ? 'Copied' : 'Copy'}
          variant="ghost"
          size="sm"
          icon={<Icon icon={copied ? CheckGlyph : CopyGlyph} size="xsm" color="inherit" />}
          onClick={() => void copy()}
        />
      ) : undefined}
    >
      <div className="px-4 py-3.5">
        {report ? <MarkdownPreview content={report} /> : <p className="type-caption text-foreground">{fallback}</p>}
      </div>
    </LoopCardGroup>
  );
}
