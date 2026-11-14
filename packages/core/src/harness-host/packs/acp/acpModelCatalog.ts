/** Apply vendor metadata before enforcing the outbound model budget. */
import type { HarnessModel } from '../../protocol.js';
import type { AcpCatalogResolution } from './acpConfigCatalog.js';
import type { AcpDialect } from './acpDialect.js';
import { boundModelCatalog } from './acpEffortCatalog.js';

export async function resolveAcpCatalogModels(
  dialect: AcpDialect,
  catalog: AcpCatalogResolution,
  options: { selectedModelId?: string | null; hasLaunchEffortSetter?: boolean; supplement?: boolean } = {},
): Promise<HarnessModel[]> {
  const selectedModelId = catalog.selectedModelId ?? options.selectedModelId ?? null;
  let models = dialect.enrichModels?.(catalog.models, {
    selectedModelId,
    thoughtConfigId: catalog.thoughtConfigId,
    fallbackEffortModelIds: catalog.fallbackEffortModelIds,
    hasLaunchEffortSetter: options.hasLaunchEffortSetter === true,
  }) ?? catalog.models;
  if (models.length === 0 && options.supplement && dialect.supplementModels) {
    models = [...await dialect.supplementModels()];
  }
  return boundModelCatalog(models, selectedModelId ?? models.find((model) => model.isDefault)?.id ?? null);
}
