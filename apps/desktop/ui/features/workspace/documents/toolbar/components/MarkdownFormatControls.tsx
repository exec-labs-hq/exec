import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useRef, useState } from 'react';
import { MoreGlyph, RedoGlyph, UndoGlyph } from '../../../../../components/icons/index.js';
import { WorkspaceMenuRow, WorkspacePopoverMenu } from '../../../components/WorkspacePopoverMenu.js';
import type { CanvasApi, TextRange } from '../../canvas/toolbar-port.js';
import {
  BLOCK_CONTROLS,
  documentShortcut,
  INLINE_CONTROLS,
  OVERFLOW_CONTROLS,
  TABLE_CONTROL,
  type FormatControl,
} from '../model.js';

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

/** The formatting cluster with keyboard roving focus and responsive overflow. */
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
      <ToolbarButton control={{ label: 'Undo', glyph: UndoGlyph, shortcut: documentShortcut('Z') }} disabled={readOnly} tabIndex={0} onClick={() => canvas.current?.undo()} />
      <ToolbarButton control={{ label: 'Redo', glyph: RedoGlyph, shortcut: documentShortcut('Shift+Z') }} disabled={readOnly} onClick={() => canvas.current?.redo()} />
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
