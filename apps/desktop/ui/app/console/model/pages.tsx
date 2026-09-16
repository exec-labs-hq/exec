import { MemoryPage } from '../../../features/memory/public.js';

export { MemoryPage };

export const PAGE_TITLE = 'mt-3 mb-5 font-display text-[28px] leading-[1.2] font-normal';
const TODO_LINE = 'type-caption my-1 text-muted-foreground';

export interface PageSpec {
  title: string;
  todo: string[];
}

export const PAGES: Record<string, PageSpec> = {
  memory: { title: 'Memory', todo: [] },
  profile: {
    title: 'Profile',
    todo: ['TODO: name/voiceprint the agent addresses you by.', 'TODO: account + model provider credentials.'],
  },
};

export function PlaceholderPage({ spec }: { spec: PageSpec }): React.JSX.Element {
  return <><h1 className={PAGE_TITLE}>{spec.title}</h1>{spec.todo.map((line) => <p key={line} className={TODO_LINE}>{line}</p>)}</>;
}
