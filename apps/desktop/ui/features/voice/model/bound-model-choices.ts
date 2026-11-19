import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { CompanionModel } from '../../../platform/tauri/companion.js';
import { keepCurrent, MAX_MODELS, modelChoices } from './model-choices.js';
import { plain } from './place-choices.js';

/** The configured bot binding stays distinct from catalog defaults and temporary catalog gaps. */
export function boundModelChoices(catalog: readonly HarnessModel[], selected: string | null | undefined,
  effortName: (id: string) => string): { models: CompanionModel[]; currentId: string | null; defaultId: string | null } {
  if (selected === undefined) return { models: [], currentId: null, defaultId: null };
  const taken = new Set(catalog.map(model => model.id));
  if (selected !== null) taken.add(selected);
  // There is an unused member among size + 1 distinct candidates; no provider ID is reserved.
  const unused = (kind: 'native_default' | 'bound_model'): string => {
    for (let suffix = 0; suffix <= taken.size; suffix++) {
      const id = `__exec_${kind}_${suffix}__`;
      if (!taken.has(id)) { taken.add(id); return id; }
    }
    throw new Error('No model choice identity is available.');
  };
  const nativeDefault = { id: unused('native_default'), name: 'Default model', isDefault: true };
  const named = modelChoices(catalog, selected, effortName).map(model => ({ ...model, isDefault: false }));
  let current: CompanionModel = nativeDefault;
  if (selected !== null) {
    const listed = named.find(model => model.id === selected);
    const safe = modelChoices([{ id: selected, displayName: selected, isDefault: false }], selected, effortName)[0];
    current = listed ?? safe ?? { id: unused('bound_model'), name: plain(selected) ?? 'Selected model' };
    if (!listed) named.push({ ...current, isDefault: false });
  }
  return { models: keepCurrent([nativeDefault, ...named], current.id, MAX_MODELS),
    currentId: current.id, defaultId: nativeDefault.id };
}
