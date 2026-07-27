/**
 * Material Icon Theme integration — resolves a file/folder name to its icon.
 *
 * The theme manifest (filename/extension → icon-name maps) is lazy-loaded once
 * as a cached chunk so it never weighs down initial console paint; it only arrives
 * when the file panel first mounts. The SVGs themselves are served under
 * /material-icons/<name>.svg by the Vite `material-icons-assets` plugin, so we
 * fetch only the icons actually on screen. Resolution mirrors the theme's own
 * precedence: exact filename → longest matching extension → default.
 */

export interface IconManifest {
  file: string;
  folder: string;
  folderExpanded: string;
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
  folderNamesExpanded: Record<string, string>;
}

let cache: IconManifest | null = null;
let pending: Promise<IconManifest> | null = null;

/** Load (once) the trimmed icon manifest. Repeated calls share one promise. */
export function loadIconManifest(): Promise<IconManifest> {
  if (cache) return Promise.resolve(cache);
  pending ??= import('material-icon-theme/dist/material-icons.json').then((module) => {
    const raw = module.default;
    cache = {
      file: raw.file,
      folder: raw.folder,
      folderExpanded: raw.folderExpanded,
      fileNames: raw.fileNames,
      fileExtensions: raw.fileExtensions,
      folderNames: raw.folderNames,
      folderNamesExpanded: raw.folderNamesExpanded,
    };
    return cache;
  });
  return pending;
}

/** Icon name for a file, honoring exact-name then longest-extension matches. */
export function fileIconName(manifest: IconManifest, fileName: string): string {
  const lower = fileName.toLowerCase();
  const exact = manifest.fileNames[lower];
  if (exact) return exact;
  const parts = lower.split('.');
  for (let i = 1; i < parts.length; i += 1) {
    const hit = manifest.fileExtensions[parts.slice(i).join('.')];
    if (hit) return hit;
  }
  return manifest.file;
}

/** Icon name for a folder, using the open variant when expanded. */
export function folderIconName(manifest: IconManifest, folderName: string, expanded: boolean): string {
  const lower = folderName.toLowerCase();
  const named = expanded ? manifest.folderNamesExpanded[lower] : manifest.folderNames[lower];
  return named ?? (expanded ? manifest.folderExpanded : manifest.folder);
}

/** URL for a resolved icon name (served by the Vite material-icons plugin). */
export const iconUrl = (name: string): string => `/material-icons/${name}.svg`;
