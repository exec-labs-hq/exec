/** The template shelf. Choosing a template only fills the ordinary Loop form. */
import { useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph } from '../../../components/icons/index.js';
import { TemplateCard, TemplateCategoryChips } from '../components/LoopTemplateCards.js';
import { CardGrid } from '../components/LoopSurfaceCards.js';
import { SearchField } from '../components/LoopSurfaceControls.js';
import { COLUMN, LoopsHeader, LoopsScreen, Toolbar } from '../components/LoopSurfaceLayout.js';
import { templatesIn, type TemplateCategory } from '../model/loop-templates.js';

export { TemplateCard, TemplateCategoryChips } from '../components/LoopTemplateCards.js';

export function LoopTemplatesPage({ onUseTemplate, onBack }: { onUseTemplate: (templateId: string) => void; onBack: () => void; }): React.JSX.Element {
  const [category, setCategory] = useState<TemplateCategory | 'all'>('all');
  const [query, setQuery] = useState('');
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return templatesIn(category).filter((template) => !term || template.name.toLowerCase().includes(term) || template.blurb.toLowerCase().includes(term) || template.goal.toLowerCase().includes(term));
  }, [category, query]);
  return <LoopsScreen><div className={COLUMN}>
    <LoopsHeader eyebrow={<button type="button" className="flex items-center gap-1 rounded-sm outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground" onClick={onBack}><Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />Loops</button>} title="Templates" subtitle="Presets for work Exec can do inside one Run of a Project you already have." />
    <Toolbar><TemplateCategoryChips category={category} onChange={setCategory} /><div className="ml-auto"><SearchField label="Search templates" placeholder="Search" value={query} onChange={setQuery} /></div></Toolbar>
    <CardGrid>{visible.map((template) => <TemplateCard key={template.id} template={template} onSelect={() => onUseTemplate(template.id)} />)}</CardGrid>
    {visible.length === 0 && <p className="py-10 text-center text-[12.5px] text-muted-foreground">No template matches that search.</p>}
  </div></LoopsScreen>;
}
