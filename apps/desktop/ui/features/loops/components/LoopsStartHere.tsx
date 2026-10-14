import { useState } from 'react';

import { templatesIn, type TemplateCategory } from '../model/loop-templates.js';
import { CardGrid } from './LoopSurfaceCards.js';
import { SectionHeading } from './LoopSurfaceState.js';
import { TemplateCard, TemplateCategoryChips } from './LoopTemplateCards.js';
import { LoopsStartCards } from './LoopsStartCards.js';

/** First-visit guidance teaches the feature instead of announcing an empty list. */
export function LoopsStartHere({
  onCreateLoop,
  onDescribeLoop,
  onOpenTemplates,
  onUseTemplate,
}: {
  onCreateLoop: () => void;
  onDescribeLoop: () => void;
  onOpenTemplates: () => void;
  onUseTemplate: (templateId: string) => void;
}): React.JSX.Element {
  const [category, setCategory] = useState<TemplateCategory | 'all'>('all');
  const visibleTemplates = templatesIn(category);

  return (
    <>
      <LoopsStartCards onCreateLoop={onCreateLoop} onDescribeLoop={onDescribeLoop} onOpenTemplates={onOpenTemplates} />
      <div className="mt-7">
        <SectionHeading title="Templates">
          <button type="button" className="rounded-sm px-1 text-[12.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground" onClick={onOpenTemplates}>Browse all</button>
        </SectionHeading>
        <div className="mb-3 overflow-x-auto pb-0.5">
          <TemplateCategoryChips category={category} onChange={setCategory} />
        </div>
        <CardGrid>
          {visibleTemplates.map((template) => <TemplateCard key={template.id} template={template} onSelect={() => onUseTemplate(template.id)} />)}
        </CardGrid>
      </div>
    </>
  );
}
