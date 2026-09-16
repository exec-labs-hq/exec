import { DescribeGlyph, EditGlyph, TemplateGlyph } from '../../../components/icons/index.js';
import { CardGrid, StartCard } from './LoopSurfaceCards.js';

/** The three explicit paths into one editable Loop draft. */
export function LoopsStartCards({
  onCreateLoop,
  onDescribeLoop,
  onOpenTemplates,
}: {
  onCreateLoop: () => void;
  onDescribeLoop: () => void;
  onOpenTemplates: () => void;
}): React.JSX.Element {
  return (
    <CardGrid>
      <StartCard accent glyph={DescribeGlyph} title="Describe it" description="Describe the outcome. Exec prepares the Loop for you." onSelect={onDescribeLoop} />
      <StartCard glyph={EditGlyph} title="Create manually" description="Choose the objective, trigger, schedule, and limits." onSelect={onCreateLoop} />
      <StartCard glyph={TemplateGlyph} title="Start from a template" description="Pick a proven starting point and make it yours." onSelect={onOpenTemplates} />
    </CardGrid>
  );
}
