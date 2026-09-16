import type { LoopSchedule, LoopType } from './contracts.js';

export const WEEKDAYS_MASK = 0b001_1111;

export interface LoopTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  /** One line, shown on the card. */
  blurb: string;
  objective: string;
  type: LoopType;
  /** Absent for a Goal template. Time is local to the reader. */
  schedule?: Omit<LoopSchedule, 'timezone'>;
  maxRunSeconds: number;
}

export type TemplateCategory =
  | 'Maintenance'
  | 'Quality'
  | 'Security'
  | 'Documentation'
  | 'Release';

export const TEMPLATE_CATEGORIES: TemplateCategory[] = [
  'Maintenance',
  'Quality',
  'Security',
  'Documentation',
  'Release',
];
