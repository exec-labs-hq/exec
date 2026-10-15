import type { Manifest } from './schema';
import { slugFromTitle } from './slug';

export function pageFilename(index: number, id: string, name: string, old: Manifest | undefined,
  occupied: Set<string>): string {
  const prefix = `pages/${String(index + 1).padStart(3, '0')}-`;
  const base = prefix + slugFromTitle(name);
  const prior = old?.pages.find((page) => page.id === id);
  if (prior?.name === name && prior.file.startsWith(prefix)) {
    occupied.add(prior.file);
    return prior.file;
  }
  const owners = new Map(old?.pages.map((page) => [page.file, page]));
  for (let suffix = 1; suffix <= 100_000; suffix++) {
    const file = base + (suffix === 1 ? '' : `-${suffix}`) + '.jsonl';
    const owner = owners.get(file);
    if (!occupied.has(file) || (owner?.id === id && owner.name === name)) {
      occupied.add(file);
      return file;
    }
  }
  throw new Error('Too many page filenames share this name');
}
