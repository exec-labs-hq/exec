const extensions = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

export function mediaRelativePath(hash: string, ext: string): string {
  if (!/^[a-f0-9]{40}$/.test(hash) || !extensions.has(ext)) {
    throw new Error('Invalid project media reference');
  }
  return `media/${hash.slice(0, 2)}/${hash}.${ext}`;
}
