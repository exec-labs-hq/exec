import { useCallback, useState } from 'react';
import { readBrand, writeBrand, type BrandColorName, type BrandStore } from '../model/brand.js';
import { draftChanged, draftOf, invalidColors, mergeDraft, type BrandDraft } from '../model/brand-draft.js';

export interface BrandDraftEditor {
  draft: BrandDraft;
  setColor: (name: BrandColorName, value: string) => void;
  setFont: (font: string) => void;
  setLogo: (layerId: string) => void;
  dirty: boolean;
  invalid: BrandColorName[];
  /** Writes the changed fields as one undo step and advances the baseline once applied. */
  apply: () => void;
}

/**
 * The brand being edited in the Style dialog. The starting point is read once when the dialog opens, so the
 * person's edits are measured against what they saw, and `apply` re-reads the brand so a change made elsewhere
 * in the meantime is not overwritten.
 */
export function useBrandDraft(store: BrandStore): BrandDraftEditor {
  const [baseline, setBaseline] = useState(() => draftOf(readBrand(store)));
  const [draft, setDraft] = useState(baseline);
  const setColor = useCallback((name: BrandColorName, value: string) => setDraft((prev) => ({ ...prev, colors: { ...prev.colors, [name]: value } })), []);
  const setFont = useCallback((font: string) => setDraft((prev) => ({ ...prev, font })), []);
  const setLogo = useCallback((logo: string) => setDraft((prev) => ({ ...prev, logo })), []);
  const apply = useCallback(() => {
    const merged = mergeDraft(readBrand(store), draft, baseline);
    writeBrand(store, merged);
    setBaseline(draft);
  }, [store, draft, baseline]);
  return { draft, setColor, setFont, setLogo, dirty: draftChanged(draft, baseline), invalid: invalidColors(draft), apply };
}
