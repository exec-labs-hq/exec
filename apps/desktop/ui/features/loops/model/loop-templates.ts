import { LOOP_TEMPLATES } from './loop-template-data.js';
import type { LoopTemplate, TemplateCategory } from './loop-template-types.js';

export { LOOP_TEMPLATES } from './loop-template-data.js';
export {
  TEMPLATE_CATEGORIES,
  WEEKDAYS_MASK,
  type LoopTemplate,
  type TemplateCategory,
} from './loop-template-types.js';

export function templatesIn(category: TemplateCategory | 'all'): LoopTemplate[] {
  return category === 'all'
    ? LOOP_TEMPLATES
    : LOOP_TEMPLATES.filter((template) => template.category === category);
}

export function templateById(id: string): LoopTemplate | null {
  return LOOP_TEMPLATES.find((template) => template.id === id) ?? null;
}

export function countIn(category: TemplateCategory | 'all'): number {
  return templatesIn(category).length;
}
