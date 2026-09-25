import { useEffect, useRef, useState } from 'react';

import { browserHistoryIcons } from '../../../platform/tauri/browser-data.js';

/** Sites asked per call; native answers at most this many. */
const BATCH = 40;

/**
 * Icons for the sites shown, by site name.
 *
 * Each site is asked for once while mounted, in batches as more rows load;
 * native keeps them, so reopening the page is quick. A failed batch is simply
 * shown with globes: icons are never worth an error.
 */
export function useSiteIcons(sites: readonly string[]): Readonly<Record<string, string>> {
  const [icons, setIcons] = useState<Record<string, string>>({});
  const askedRef = useRef(new Set<string>());
  // For the mount, not one run of the effect: a batch still answering when
  // more rows load must still land, as its sites are never asked again.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const asked = askedRef.current;
    const wanted = [...new Set(sites)].filter((site) => site && !asked.has(site));
    for (let start = 0; start < wanted.length; start += BATCH) {
      const batch = wanted.slice(start, start + BATCH);
      batch.forEach((site) => asked.add(site));
      void browserHistoryIcons(batch)
        .then((found) => { if (mountedRef.current) setIcons((current) => ({ ...current, ...found })); })
        .catch(() => { /* Shown with globes; asked again when reopened. */ });
    }
  }, [sites]);

  return icons;
}
