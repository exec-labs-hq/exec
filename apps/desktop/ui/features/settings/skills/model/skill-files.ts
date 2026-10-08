import type { SkillFileEntry } from '../../../orchestration/public.js';

export type SkillFileKind = 'markdown' | 'code';

export interface SkillTreeFile {
  type: 'file';
  name: string;
  path: string;
  size: number;
}

export interface SkillTreeFolder {
  type: 'folder';
  name: string;
  path: string;
  children: SkillTreeNode[];
}

export type SkillTreeNode = SkillTreeFile | SkillTreeFolder;

export const SKILL_ENTRYPOINT = 'SKILL.md';

/** Nests flat relative paths into folders. Folders sort before files, `SKILL.md` leads the root. */
export function buildSkillTree(entries: readonly SkillFileEntry[]): SkillTreeNode[] {
  const root: SkillTreeFolder = { type: 'folder', name: '', path: '', children: [] };
  for (const entry of entries) {
    const parts = entry.path.split('/');
    let folder = root;
    parts.slice(0, -1).forEach((name, index) => {
      const path = parts.slice(0, index + 1).join('/');
      let next = folder.children.find((child): child is SkillTreeFolder => child.type === 'folder' && child.path === path);
      if (!next) {
        next = { type: 'folder', name, path, children: [] };
        folder.children.push(next);
      }
      folder = next;
    });
    folder.children.push({ type: 'file', name: parts[parts.length - 1] ?? entry.path, path: entry.path, size: entry.size });
  }
  const rank = (node: SkillTreeNode): number => (node.path === SKILL_ENTRYPOINT ? 0 : node.type === 'folder' ? 1 : 2);
  const sort = (nodes: SkillTreeNode[]): SkillTreeNode[] => {
    nodes.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    for (const node of nodes) if (node.type === 'folder') sort(node.children);
    return nodes;
  };
  return sort(root.children);
}

export function skillFileKind(path: string): SkillFileKind {
  return /\.(md|markdown|mdx)$/i.test(path) ? 'markdown' : 'code';
}

/** Short language label for the file header, from the extension. */
export function skillFileLanguage(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  if (!path.includes('.')) return 'Text';
  const names: Record<string, string> = {
    py: 'Python', js: 'JavaScript', mjs: 'JavaScript', ts: 'TypeScript', tsx: 'TSX', json: 'JSON',
    sh: 'Shell', bash: 'Shell', zsh: 'Shell', yml: 'YAML', yaml: 'YAML', toml: 'TOML', md: 'Markdown',
    rs: 'Rust', go: 'Go', html: 'HTML', css: 'CSS', txt: 'Text',
  };
  return names[extension] ?? extension.toUpperCase();
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Removes a leading YAML frontmatter block so the preview starts at the document. */
export function stripFrontmatter(markdown: string): string {
  const match = /^\s*---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(markdown);
  return match ? markdown.slice(match[0].length) : markdown;
}
