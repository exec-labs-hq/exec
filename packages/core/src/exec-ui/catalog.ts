/**
 * The vocabulary the model may use. Each tag lists the props it accepts and how each is checked;
 * anything else is dropped. Renderers receive only values that passed this table.
 */
export type PropKind = 'string' | 'number' | 'boolean' | 'array' | 'any' | 'bind' | { oneOf: readonly string[] };

export interface TagSpec {
  /** `blocks` holds elements, `inline` holds text and `{expressions}` joined into one string, `none` holds nothing. */
  content: 'blocks' | 'inline' | 'none';
  props: Readonly<Record<string, PropKind>>;
  required?: readonly string[];
}

/** Maximum scenes shown or spoken in one lesson (shared by renderer, conductor, call pill, and guidance). */
export const MAX_LESSON_SCENES = 40;
/** Maximum characters in a scene's `say` speech line (matches native voice_narrate MAX_LINE_CHARS = 600). */
export const MAX_SCENE_SAY_CHARS = 600;

const TONES = { oneOf: ['default', 'muted', 'accent', 'success', 'warning', 'danger'] } as const;
const ALIGN = { oneOf: ['start', 'center', 'end', 'stretch'] } as const;

export const CATALOG = {
  stack: { content: 'blocks', props: { gap: 'number', align: ALIGN } },
  row: { content: 'blocks', props: { gap: 'number', align: ALIGN, justify: { oneOf: ['start', 'center', 'end', 'between'] }, wrap: 'boolean' } },
  grid: { content: 'blocks', props: { columns: 'number', gap: 'number' } },
  card: { content: 'blocks', props: { title: 'string', description: 'string', tone: TONES } },
  divider: { content: 'none', props: {} },
  heading: { content: 'inline', props: { size: { oneOf: ['sm', 'md', 'lg'] } } },
  text: { content: 'inline', props: { tone: TONES, size: { oneOf: ['sm', 'md'] }, bold: 'boolean' } },
  caption: { content: 'inline', props: {} },
  badge: { content: 'inline', props: { tone: TONES } },
  stat: { content: 'none', props: { label: 'string', value: 'any', hint: 'string', tone: TONES }, required: ['label', 'value'] },
  progress: { content: 'none', props: { value: 'number', max: 'number', label: 'string', tone: TONES }, required: ['value'] },
  table: { content: 'none', props: { columns: 'array', rows: 'array' }, required: ['columns', 'rows'] },
  chart: {
    content: 'none',
    props: { type: { oneOf: ['bar', 'line'] }, data: 'array', x: 'string', y: 'any', height: 'number', prefix: 'string', suffix: 'string' },
    required: ['data', 'x', 'y'],
  },
  steps: { content: 'none', props: { items: 'array', active: 'number' }, required: ['items'] },
  flow: { content: 'none', props: { items: 'array', direction: { oneOf: ['row', 'column'] } }, required: ['items'] },
  graph: { content: 'none', props: { nodes: 'array', edges: 'array', direction: { oneOf: ['row', 'column'] } }, required: ['nodes'] },
  reveal: { content: 'blocks', props: { prompt: 'string', label: 'string' }, required: ['prompt'] },
  lesson: { content: 'blocks', props: { title: 'string' } },
  scene: { content: 'blocks', props: { say: 'string', title: 'string' }, required: ['say'] },
  slider: { content: 'none', props: { bind: 'bind', label: 'string', min: 'number', max: 'number', step: 'number', prefix: 'string', suffix: 'string' }, required: ['bind', 'min', 'max'] },
  choice: { content: 'none', props: { bind: 'bind', label: 'string', options: 'array', multiple: 'boolean' }, required: ['bind', 'options'] },
  toggle: { content: 'none', props: { bind: 'bind', label: 'string' }, required: ['bind'] },
  input: { content: 'none', props: { bind: 'bind', label: 'string', type: { oneOf: ['text', 'number'] }, placeholder: 'string', min: 'number', max: 'number' }, required: ['bind'] },
  button: {
    content: 'inline',
    props: {
      action: { oneOf: ['send', 'copy', 'open'] }, message: 'string', text: 'string', url: 'string',
      variant: { oneOf: ['primary', 'secondary', 'quiet'] }, disabled: 'boolean',
    },
    required: ['action'],
  },
} as const satisfies Record<string, TagSpec>;

export type UiTag = keyof typeof CATALOG;

export const isUiTag = (name: string): name is UiTag => Object.hasOwn(CATALOG, name);
