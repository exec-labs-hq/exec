import { useEffect, useState } from 'react';
import {
  fileIconName,
  iconUrl,
  loadIconManifest,
  type IconManifest,
} from '../../files/model/material-icons.js';

/** Resolves the shared Material Icon Theme manifest so changed files match the Files tree. */
export function useMaterialFileIcons(): (fileName: string) => string | null {
  const [manifest, setManifest] = useState<IconManifest | null>(null);

  useEffect(() => {
    let active = true;
    void loadIconManifest()
      .then((loaded) => {
        if (active) setManifest(loaded);
      })
      .catch(() => {
        // Fallback glyph renders when the icon manifest is unavailable in unit tests.
      });
    return () => {
      active = false;
    };
  }, []);

  return (fileName: string) => (manifest ? iconUrl(fileIconName(manifest, fileName)) : null);
}
