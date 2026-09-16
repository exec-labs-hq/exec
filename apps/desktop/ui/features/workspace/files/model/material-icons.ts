/** Lazy Material Icon Theme resolution for Workspace file surfaces. */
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

export function loadIconManifest(): Promise<IconManifest> {
  if (cache) return Promise.resolve(cache);
  pending ??= import('material-icon-theme/dist/material-icons.json').then((module) => {
    const raw = module.default;
    cache = {
      file: raw.file, folder: raw.folder, folderExpanded: raw.folderExpanded,
      fileNames: raw.fileNames, fileExtensions: raw.fileExtensions,
      folderNames: raw.folderNames, folderNamesExpanded: raw.folderNamesExpanded,
    };
    return cache;
  });
  return pending;
}

export function fileIconName(manifest: IconManifest, fileName: string): string {
  const lower = fileName.toLowerCase();
  const exact = manifest.fileNames[lower];
  if (exact) return exact;
  const parts = lower.split('.');
  for (let index = 1; index < parts.length; index += 1) {
    const hit = manifest.fileExtensions[parts.slice(index).join('.')];
    if (hit) return hit;
  }
  return manifest.file;
}

export function folderIconName(manifest: IconManifest, folderName: string, expanded: boolean): string {
  const lower = folderName.toLowerCase();
  const named = expanded ? manifest.folderNamesExpanded[lower] : manifest.folderNames[lower];
  return named ?? (expanded ? manifest.folderExpanded : manifest.folder);
}

export const iconUrl = (name: string): string => `/material-icons/${name}.svg`;
