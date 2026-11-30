import { useMemo } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import type { SceneNode } from '@exec-studio/scene-graph';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { InstructionsDialog, type DialogCompanion } from '../../../instructions/public.js';
import { brandWarnings } from '../../model/brand-checks.js';
import { BRAND_IMPORT_PROMPT } from '../../model/brand-import-prompt.js';
import { normalizeHex, type BrandKit } from '../../model/brand.js';
import { selectedNodes } from '../../model/selection.js';
import { styleScope } from '../../model/style-scope.js';
import { useBrandDraft } from '../../runtime/useBrandDraft.js';
import { useInstalledFonts } from '../../runtime/useInstalledFonts.js';
import { BrandFields } from './BrandFields.js';

const isImageLayer = (node: SceneNode): boolean => node.fills.some((fill) => fill.type === 'IMAGE');

/**
 * The Style of one saved canvas or video: its brand (colors, font, logo) as the project's Brand variables, and its
 * notes as `AGENTS.md` in its folder. One Save writes both, applying brand variables before saving notes.
 */
export function StyleDialog({ tab, editor, canEdit = () => true, onCompose, onClose }: {
  tab: CanvasWorkspaceTab;
  editor: Editor;
  canEdit?: () => boolean;
  /** Fills the prompt box. Only a canvas offers it, because only a canvas agent can set variables. */
  onCompose?: (prompt: string) => void;
  onClose: () => void;
}): React.JSX.Element | null {
  const scope = styleScope(tab);
  const brand = useBrandDraft(editor);
  const fonts = useInstalledFonts();
  const { draft } = brand;
  const editable = canEdit();
  const kit = useMemo<Pick<BrandKit, 'colors' | 'font'>>(() => ({
    colors: Object.fromEntries(Object.entries(draft.colors).flatMap(([name, value]) => {
      const hex = normalizeHex(value);
      return hex ? [[name, hex]] : [];
    })),
    font: draft.font,
  }), [draft.colors, draft.font]);
  // The dialog is modal, so the selection cannot change while it is open and is read as it renders.
  const picked = tab.surface === 'editor' ? undefined : selectedNodes(editor).find(isImageLayer);
  const logo = tab.surface === 'editor'
    ? null
    : {
        name: editor.graph.getNode(draft.logo)?.name ?? '',
        canUseSelection: picked !== undefined && picked.id !== draft.logo,
        useSelection: () => { if (picked) brand.setLogo(picked.id); },
      };
  const companion: DialogCompanion = {
    dirty: brand.dirty,
    invalid: brand.invalid.length > 0,
    disabled: !editable,
    apply: () => {
      if (!canEdit()) throw new Error('Editing is unavailable.');
      brand.apply();
    },
    node: ({ saving }) => (
      <BrandFields editor={brand} fonts={fonts} disabled={!editable || saving} warnings={brandWarnings(kit, fonts)}
        logo={logo}
        onAskAgent={onCompose && tab.surface !== 'editor' ? () => { onCompose(BRAND_IMPORT_PROMPT); onClose(); } : undefined} />
    ),
  };
  return scope ? <InstructionsDialog threadId={tab.threadId} subject={tab.title} scope={scope} companion={companion} onClose={onClose} /> : null;
}
