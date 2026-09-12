/**
 * One strip of controls above a Markdown document, wherever one is shown.
 *
 * A workspace file and a plan are the same document in two places, so they get
 * the same controls: the mode toggle, and - while the Markdown is being edited -
 * the formatting actions. Only the file half differs. A workspace tab owns a
 * file name and an explicit Save; a plan is named by its own first line and
 * saves itself, so it passes no `file` and that end of the strip stays empty
 * rather than being filled with something invented to balance it.
 *
 * Formatting maps to the canvas' small pure transforms. There is no rich-text
 * model, parser duplication, or preview process to keep alive while writing.
 */
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BoldGlyph,
  BulletListGlyph,
  EyeClosedGlyph,
  EyeOpenGlyph,
  Heading1Glyph,
  Heading2Glyph,
  InlineCodeGlyph,
  ItalicGlyph,
  LinkGlyph,
  MoreGlyph,
  OrderedListGlyph,
  QuoteGlyph,
  RedoGlyph,
  StrikethroughGlyph,
  TableGlyph,
  TaskListGlyph,
  UndoGlyph,
} from '../../shared/icons.js';
import { WorkspaceMenuRow, WorkspacePopoverMenu } from '../WorkspacePopoverMenu.js';
import { insertLink, toggleInlineMark, toggleLinePrefix } from './canvas/markdown-ops.js';
import type { CanvasApi, TextRange } from './canvas/index.js';

/** Reading the document, or working on its Markdown. */
export type DocumentMode = 'preview' | 'developer';

/**
 * One quiet button that switches reading and writing, labelled with where it
 * goes: Edit while reading, Preview while writing.
 *
 * This replaced a two-state pill. A segmented switch asks a person to read both
 * states and locate the thumb; a single word that names its destination is one
 * thing to read and one target to hit. It carries a soft filled surface rather
 * than a glyph, so it reads as a real control at a glance without competing
 * with the primary action beside it. Exported so every Markdown surface - a
 * workspace file's toolbar and a plan's command line - uses the same control.
 */
export function DocumentModeButton({
  mode,
  onChange,
}: {
  mode: DocumentMode;
  onChange: (mode: DocumentMode) => void;
}): React.JSX.Element {
  const writing = mode === 'developer';
  const label = writing ? 'Preview' : 'Edit';
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={writing}
        onClick={() => onChange(writing ? 'preview' : 'developer')}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-compact-control bg-muted text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted-foreground/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-agent"
      >
        <Icon icon={writing ? EyeOpenGlyph : EyeClosedGlyph} size="xsm" color="inherit" />
      </button>
    </Tooltip>
  );
}

interface FormatControl {
  id: string;
  label: string;
  glyph: IconType;
  shortcut?: string;
  transform: (range: TextRange) => TextRange;
}

function nameParts(title: string): { stem: string; extension: string } {
  const match = title.match(/^(.*?)(\.md)$/i);
  return match
    ? { stem: match[1] ?? title, extension: match[2] ?? '' }
    : { stem: title, extension: '.md' };
}

function shortcut(key: string): string {
  return `${typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+'}${key}`;
}

/** Mirrors native validation for immediate feedback. Rust remains authoritative. */
export function markdownTitleCanSave(value: string): boolean {
  const trimmed = value.trim();
  return value === trimmed
    && trimmed.length > 0
    && trimmed.length <= 156
    && !trimmed.startsWith('.')
    && !trimmed.endsWith('.')
    && !trimmed.includes('/')
    && !trimmed.includes('\\')
    && ![...trimmed].some((character) => character <= '\u001F' || '<>:*?|"'.includes(character));
}

const INLINE_CONTROLS: readonly FormatControl[] = [
  { id: 'bold', label: 'Bold', glyph: BoldGlyph, shortcut: shortcut('B'), transform: (range) => toggleInlineMark(range, '**') },
  { id: 'italic', label: 'Italic', glyph: ItalicGlyph, shortcut: shortcut('I'), transform: (range) => toggleInlineMark(range, '*') },
  { id: 'strike', label: 'Strikethrough', glyph: StrikethroughGlyph, transform: (range) => toggleInlineMark(range, '~~') },
  { id: 'code', label: 'Inline code', glyph: InlineCodeGlyph, transform: (range) => toggleInlineMark(range, '`') },
  { id: 'link', label: 'Link', glyph: LinkGlyph, shortcut: shortcut('K'), transform: insertLink },
];

const BLOCK_CONTROLS: readonly FormatControl[] = [
  { id: 'heading-1', label: 'Heading 1', glyph: Heading1Glyph, transform: (range) => toggleLinePrefix(range, '# ') },
  { id: 'heading-2', label: 'Heading 2', glyph: Heading2Glyph, transform: (range) => toggleLinePrefix(range, '## ') },
  { id: 'bullet-list', label: 'Bulleted list', glyph: BulletListGlyph, transform: (range) => toggleLinePrefix(range, '- ') },
  { id: 'ordered-list', label: 'Numbered list', glyph: OrderedListGlyph, transform: (range) => toggleLinePrefix(range, '1. ') },
  { id: 'task-list', label: 'Task list', glyph: TaskListGlyph, transform: (range) => toggleLinePrefix(range, '- [ ] ') },
  { id: 'quote', label: 'Quote', glyph: QuoteGlyph, transform: (range) => toggleLinePrefix(range, '> ') },
];

function insertTable(range: TextRange): TextRange {
  const before = range.text.slice(0, range.from);
  const after = range.text.slice(range.to);
  const leadingSpace = before.length === 0 || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trailingSpace = after.length === 0 || after.startsWith('\n') ? '' : '\n';
  const table = '| Column | Column |\n| --- | --- |\n|  |  |';
  const from = range.from + leadingSpace.length + 2;
  return { text: `${before}${leadingSpace}${table}${trailingSpace}${after}`, from, to: from };
}

const TABLE_CONTROL: FormatControl = { id: 'table', label: 'Insert table', glyph: TableGlyph, transform: insertTable };
const OVERFLOW_CONTROLS: readonly FormatControl[] = [
  INLINE_CONTROLS[2],
  INLINE_CONTROLS[3],
  ...BLOCK_CONTROLS,
  TABLE_CONTROL,
].filter((control): control is FormatControl => control !== undefined);

function Divider({ className = '' }: { className?: string }): React.JSX.Element {
  return <span aria-hidden="true" className={`mx-1 h-4 w-px shrink-0 bg-border ${className}`} />;
}

function ToolbarButton({
  control,
  onClick,
  disabled = false,
  className = '',
  buttonRef,
  tabIndex = -1,
}: {
  control: Pick<FormatControl, 'label' | 'glyph' | 'shortcut'>;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
  tabIndex?: number;
}): React.JSX.Element {
  const label = control.shortcut ? `${control.label} · ${control.shortcut}` : control.label;
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        ref={buttonRef}
        aria-label={control.label}
        disabled={disabled}
        tabIndex={tabIndex}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        className={`grid h-7 w-7 shrink-0 place-items-center rounded-compact-control text-muted-foreground outline-none transition-colors duration-(--duration-fast) enabled:hover:bg-muted enabled:hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-agent disabled:opacity-40 ${className}`}
      >
        <Icon icon={control.glyph} size="xsm" color="inherit" strokeWidth={2.25} />
      </button>
    </Tooltip>
  );
}

function visibleToolbarButtons(toolbar: HTMLDivElement): HTMLButtonElement[] {
  return Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button'))
    .filter((button) => button.offsetParent !== null && !button.disabled);
}

function setRovingToolbarButton(buttons: readonly HTMLButtonElement[], current: HTMLButtonElement): void {
  for (const button of buttons) button.tabIndex = button === current ? 0 : -1;
}

function moveToolbarFocus(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const buttons = visibleToolbarButtons(event.currentTarget);
  if (buttons.length === 0) return;
  event.preventDefault();
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const target = event.key === 'Home'
    ? buttons[0]
    : event.key === 'End'
      ? buttons.at(-1)
      : event.key === 'ArrowRight'
        ? buttons[(current + 1 + buttons.length) % buttons.length]
        : buttons[(current - 1 + buttons.length) % buttons.length];
  if (!target) return;
  setRovingToolbarButton(buttons, target);
  target.focus();
}

/** A document the person names and saves themselves. */
export interface DocumentFile {
  /** Null until the first save creates it. */
  path: string | null;
  title: string;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  onSave: (title: string) => void;
}

/**
 * The file name, its Save, and the state between them.
 *
 * One hook rather than two components because the name field and the Save
 * button sit at opposite ends of the strip while sharing one draft and one
 * validity rule. Called unconditionally with `null` for a document that has no
 * file, so a plan and a workspace tab run the same hooks in the same order.
 */
function useFileControls(file: DocumentFile | null, readOnly: boolean): {
  name: React.ReactNode;
  status: React.ReactNode;
  save: React.ReactNode;
} {
  const { stem, extension } = useMemo(() => nameParts(file?.title ?? ''), [file?.title]);
  const [draftTitle, setDraftTitle] = useState(stem);
  useEffect(() => setDraftTitle(stem), [stem]);

  if (!file) return { name: null, status: null, save: null };

  const nextTitle = `${draftTitle}${extension}`;
  // A draft has nothing on disk, so there is always something for Save to do -
  // even an empty document the person means to keep.
  const unsaved = file.path === null || file.dirty || nextTitle !== file.title;
  const titleIsValid = markdownTitleCanSave(draftTitle);
  const requestSave = (): void => {
    if (readOnly || file.saving || !titleIsValid || !unsaved) return;
    file.onSave(nextTitle);
  };

  return {
    name: (
      <label
        className="flex h-7 min-w-0 max-w-44 shrink-0 items-center rounded-sm bg-muted px-2 font-mono type-micro text-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-agent"
        title={file.path ?? 'Not saved yet'}
      >
        <span className="sr-only">Markdown file name</span>
        <input
          value={draftTitle}
          disabled={readOnly}
          maxLength={156}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            requestSave();
          }}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          aria-label="Markdown file name"
        />
        <span className="shrink-0 text-muted-foreground">{extension}</span>
      </label>
    ),
    status: (
      <>
        {file.saving && <span className="shrink-0 type-hint normal-case tracking-normal text-muted-foreground" aria-live="polite">Saving</span>}
        {file.saveError && <span className="max-w-48 shrink-0 truncate type-hint normal-case tracking-normal text-destructive" role="alert">{file.saveError}</span>}
      </>
    ),
    save: (
      <button
        type="button"
        disabled={readOnly || !unsaved || !titleIsValid || file.saving}
        onClick={requestSave}
        className="flex h-7 shrink-0 items-center rounded-compact-control bg-primary px-2.5 type-button text-primary-foreground outline-none transition-[opacity,transform] duration-(--duration-fast) enabled:hover:opacity-90 enabled:active:scale-95 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-agent disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground"
      >
        Save
      </button>
    ),
  };
}

/**
 * The formatting cluster: undo/redo, inline marks, block prefixes, and a table,
 * with the less-used half collapsing into an overflow menu on narrow widths.
 *
 * It is its own `role="toolbar"` with roving focus, so it drops into any strip
 * that has an editor to act on - the workspace document toolbar and the plan's
 * single header line both compose it rather than each carrying their own copy.
 */
export function MarkdownFormatControls({
  canvas,
  readOnly,
  className = '',
}: {
  canvas: { current: CanvasApi | null };
  readOnly: boolean;
  className?: string;
}): React.JSX.Element {
  const [overflowTarget, setOverflowTarget] = useState<{ x: number; y: number } | null>(null);
  const overflowButtonRef = useRef<HTMLButtonElement>(null);
  const applyTransform = (transform: (range: TextRange) => TextRange): void => {
    const api = canvas.current;
    const range = api?.range();
    if (api && range) api.applyRange(transform(range));
  };
  return (
    <div
      role="toolbar"
      aria-label="Markdown formatting"
      onKeyDown={moveToolbarFocus}
      onFocusCapture={(event) => {
        if (!(event.target instanceof HTMLButtonElement)) return;
        setRovingToolbarButton(visibleToolbarButtons(event.currentTarget), event.target);
      }}
      className={`flex min-w-0 items-center overflow-hidden ${className}`}
    >
      <ToolbarButton control={{ label: 'Undo', glyph: UndoGlyph, shortcut: shortcut('Z') }} disabled={readOnly} tabIndex={0} onClick={() => canvas.current?.undo()} />
      <ToolbarButton control={{ label: 'Redo', glyph: RedoGlyph, shortcut: shortcut('Shift+Z') }} disabled={readOnly} onClick={() => canvas.current?.redo()} />
      <Divider />
      <ToolbarButton control={INLINE_CONTROLS[0]!} disabled={readOnly} onClick={() => applyTransform(INLINE_CONTROLS[0]!.transform)} />
      <ToolbarButton control={INLINE_CONTROLS[1]!} disabled={readOnly} onClick={() => applyTransform(INLINE_CONTROLS[1]!.transform)} />
      <ToolbarButton control={INLINE_CONTROLS[4]!} disabled={readOnly} onClick={() => applyTransform(INLINE_CONTROLS[4]!.transform)} />
      <div className="hidden min-[800px]:contents">
        <ToolbarButton control={INLINE_CONTROLS[2]!} disabled={readOnly} onClick={() => applyTransform(INLINE_CONTROLS[2]!.transform)} />
        <ToolbarButton control={INLINE_CONTROLS[3]!} disabled={readOnly} onClick={() => applyTransform(INLINE_CONTROLS[3]!.transform)} />
        <Divider />
        {BLOCK_CONTROLS.map((control) => (
          <ToolbarButton key={control.id} control={control} disabled={readOnly} onClick={() => applyTransform(control.transform)} />
        ))}
        <ToolbarButton control={TABLE_CONTROL} disabled={readOnly} onClick={() => applyTransform(TABLE_CONTROL.transform)} />
      </div>
      <ToolbarButton
        control={{ label: 'More Markdown options', glyph: MoreGlyph }}
        disabled={readOnly}
        className="min-[800px]:hidden"
        buttonRef={overflowButtonRef}
        onClick={() => {
          const rect = overflowButtonRef.current?.getBoundingClientRect();
          if (rect) setOverflowTarget((current) => current ? null : { x: rect.right, y: rect.bottom + 4 });
        }}
      />
      <WorkspacePopoverMenu
        target={overflowTarget}
        width={208}
        ariaLabel="More Markdown formatting"
        trigger={() => overflowButtonRef.current}
        onDismiss={() => setOverflowTarget(null)}
      >
        {OVERFLOW_CONTROLS.map((control) => (
          <WorkspaceMenuRow
            key={control.id}
            label={control.label}
            icon={control.glyph}
            onClick={() => {
              applyTransform(control.transform);
              setOverflowTarget(null);
            }}
          />
        ))}
      </WorkspacePopoverMenu>
    </div>
  );
}

export function DocumentToolbar({
  canvas,
  file,
  readOnly,
  mode,
  onModeChange,
}: {
  canvas: { current: CanvasApi | null };
  /** A named file with its own Save. Absent for a plan, which saves itself. */
  file: DocumentFile | null;
  /** Reading the rendered document, or editing its Markdown. */
  mode: DocumentMode;
  /** Null when the toggle lives elsewhere, such as a plan's own header. */
  onModeChange: ((mode: DocumentMode) => void) | null;
  /** The document is not the person's to change right now. */
  readOnly: boolean;
}): React.JSX.Element | null {
  const fileControls = useFileControls(file, readOnly);
  // Nothing to put in it: no file to name, no formatting to offer while
  // reading, and a toggle that is somewhere else. An empty band is worse than
  // no band, so there is no band.
  const empty = !file && mode === 'preview' && !onModeChange;
  if (empty) return null;

  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
      {fileControls.name}
      {/* Formatting acts on the editor. In Preview there is no editor to act on,
          and a row of controls that do nothing is worse than no row at all. */}
      {mode === 'developer' && <MarkdownFormatControls canvas={canvas} readOnly={readOnly} />}
      {/* Status, the mode switch, and Save ride together at the far right with
          the primary Save in the corner, kept clear of the formatting cluster
          by the auto margin so nothing crowds the table control beside it. */}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {fileControls.status}
        {onModeChange && <DocumentModeButton mode={mode} onChange={onModeChange} />}
        {fileControls.save}
      </div>
    </div>
  );
}
