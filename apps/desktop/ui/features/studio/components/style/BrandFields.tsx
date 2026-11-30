import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import { BRAND_COLORS, MAX_FONT } from '../../model/brand.js';
import type { BrandDraftEditor } from '../../runtime/useBrandDraft.js';
import { BrandColorField } from './BrandColorField.js';

const NONE = '__none__';

/** What the logo row can do right now: the layer it holds, and whether the selection can replace it. */
export interface LogoState {
  /** Name of the layer the logo points to, or empty when there is none. */
  name: string;
  canUseSelection: boolean;
  useSelection: () => void;
}

/**
 * The structured half of a brand: four colors, a font and a logo layer. The text box below it holds the rest, the
 * mood and the rules. Warnings are advice and never disable anything.
 */
export function BrandFields({ editor, fonts, logo, warnings, disabled, onAskAgent }: {
  editor: BrandDraftEditor;
  /** Installed families, or null/empty when they cannot be listed, which turns the font into a free text field. */
  fonts: readonly string[] | null;
  logo: LogoState | null;
  warnings: readonly string[];
  disabled: boolean;
  onAskAgent?: () => void;
}): React.JSX.Element {
  const { draft } = editor;
  const listed = fonts !== null && fonts.length > 0;
  const trimmedFont = draft.font.trim();
  const matchedFont = fonts?.find((family) => family.toLowerCase() === trimmedFont.toLowerCase());
  const options = [
    { value: NONE, label: 'Default font' },
    ...(trimmedFont && fonts && !matchedFont ? [{ value: draft.font, label: draft.font }] : []),
    ...(fonts ?? []).map((family) => ({ value: family, label: family })),
  ];
  const selectedFont = (matchedFont ?? (trimmedFont ? draft.font : '')) || NONE;
  return (
    <section aria-label="Brand" className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-caption font-medium text-foreground">Brand</h3>
        {onAskAgent && <Button label="Fill from a site or image" variant="ghost" size="sm" onClick={onAskAgent} isDisabled={disabled} />}
      </div>
      <div className="grid grid-cols-4 gap-2">
        {BRAND_COLORS.map(({ name, label }) => (
          <BrandColorField key={name} label={label} value={draft.colors[name]} disabled={disabled}
            invalid={editor.invalid.includes(name)} onChange={(next) => editor.setColor(name, next)} />
        ))}
      </div>
      <div className={logo ? 'grid grid-cols-2 gap-2' : 'flex flex-col'}>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="type-micro text-muted-foreground">Font</span>
          {listed ? (
            <Selector label="Font" isLabelHidden size="sm" value={selectedFont} isDisabled={disabled}
              onChange={(next) => editor.setFont(next === NONE ? '' : next)} options={options} />
          ) : (
            <input aria-label="Font" value={draft.font} disabled={disabled} spellCheck={false} maxLength={MAX_FONT} placeholder="Inter"
              onChange={(event) => editor.setFont(event.target.value)}
              className="h-7 min-w-0 rounded-compact-control border border-border bg-background px-2 type-caption text-foreground outline-none placeholder:text-muted-foreground focus:border-border-strong disabled:opacity-50" />
          )}
        </div>
        {logo && (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="type-micro text-muted-foreground">Logo</span>
            <div className="flex h-7 items-center gap-1.5">
              <span className={`min-w-0 flex-1 truncate type-caption ${logo.name ? 'text-foreground' : 'text-muted-foreground'}`}>{logo.name || 'None'}</span>
              <Button label="Use selection" variant="secondary" size="sm" onClick={logo.useSelection} isDisabled={disabled || !logo.canUseSelection} />
              {draft.logo && <Button label="Clear" variant="ghost" size="sm" onClick={() => editor.setLogo('')} isDisabled={disabled} />}
            </div>
          </div>
        )}
      </div>
      {warnings.length > 0 && (
        <ul aria-label="Brand advice" className="flex flex-col gap-0.5">
          {warnings.map((text) => <li key={text} className="type-hint normal-case tracking-normal text-muted-foreground">{text}</li>)}
        </ul>
      )}
    </section>
  );
}
