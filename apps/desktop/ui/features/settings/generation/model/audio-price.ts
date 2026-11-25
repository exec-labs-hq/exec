import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import type { StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';
import { formatExactUsd, formatUsd, type ModelPriceBadge } from './price-format.js';

/** A rate scaled to the unit people think in, without float noise such as 0.027500000000000004. */
const scaled = (rate: number, factor: number): number => Number((rate * factor).toPrecision(12));

/**
 * The price of an audio model in the unit its provider bills: a song or clip of music, a thousand
 * characters of speech, a minute of captions. Null for any other unit, which the caller prices as an image.
 */
export function audioRatePrice(model: StudioImageModel | StudioMediaModel, rate: number): ModelPriceBadge | null {
  // A voice price can be a reservation rather than the final bill, so it is stated as a ceiling.
  const upTo = model.priceEstimate === 'estimated' ? 'Up to ' : '';
  switch (model.rateUnit) {
    case 'song':
    case 'clip':
      return { label: `${formatUsd(rate)}/${model.rateUnit}`, description: `${upTo}${formatExactUsd(model.rateUsd ?? '')} per ${model.rateUnit}` };
    case 'character': {
      const perThousand = scaled(rate, 1000);
      return { label: `${formatUsd(perThousand)}/1K chars`, description: `${upTo}${formatExactUsd(String(perThousand))} per 1,000 characters` };
    }
    case 'second': {
      const perMinute = scaled(rate, 60);
      return { label: `${formatUsd(perMinute)}/min`, description: `${upTo}${formatExactUsd(String(perMinute))} per minute of audio` };
    }
    default:
      return null;
  }
}
