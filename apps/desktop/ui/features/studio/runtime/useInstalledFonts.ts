import { useEffect, useState } from 'react';
import { studioFontsList } from '../../../platform/tauri/studio/fonts.js';

/**
 * The font families installed on this Mac, sorted, once per mount. `null` while loading and `[]` when the list
 * could not be read, so a caller can fall back to free text instead of blocking on a list it cannot get.
 */
export function useInstalledFonts(): readonly string[] | null {
  const [families, setFamilies] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let live = true;
    studioFontsList().then(
      (result) => { if (live) setFamilies([...new Set(result.families.map((item) => item.family))].sort((a, b) => a.localeCompare(b))); },
      () => { if (live) setFamilies([]); },
    );
    return () => { live = false; };
  }, []);
  return families;
}
