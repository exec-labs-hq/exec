import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';

/** Recommended models first (by rank), then the rest by name, the order the canvas picker uses. */
export function orderedModels(models: readonly StudioImageModel[]): StudioImageModel[] {
  return [...models].sort((a, b) => Number(b.featured) - Number(a.featured)
    || (a.featured && b.featured ? a.rank - b.rank : 0)
    || a.name.localeCompare(b.name));
}

/** "From $0.13 per image": the cheapest price the server sent, as sent. Null when it cannot price the model. */
export function fromPrice(model: StudioImageModel): string | null {
  if (model.priceEstimate === 'unavailable') return null;
  const cheapest = Object.values(model.priceByResolution)
    .filter((price) => Number.isFinite(Number(price)))
    .sort((a, b) => Number(a) - Number(b))[0];
  return cheapest === undefined ? null : `From $${cheapest} per image`;
}

/** The model a new canvas starts with: this device's choice while the catalog still lists it, else the catalog default. */
export function selectedRef(deviceDefault: string | null, models: readonly StudioImageModel[], catalogDefault: string | null): string | null {
  return deviceDefault !== null && models.some((model) => model.ref === deviceDefault) ? deviceDefault : catalogDefault;
}
