import { describe, expect, it } from 'vitest';
import { isExecFile, isImportantFile, isMarkdownFile, selectLibraryItems } from '../model/filter-items.js';
import type { LibraryFilters, LibraryItem, LibraryLocation } from '../model/types.js';

const filters: LibraryFilters = { repositoryId: null, tab: 'overview', query: '' };
const locations: LibraryLocation[] = [
  { key: 'one-main', repositoryId: 'one', repositoryName: 'One', threadId: 'a', name: 'main', path: '/one' },
  { key: 'one-feat', repositoryId: 'one', repositoryName: 'One', threadId: 'b', name: 'feat', path: '/one-feat' },
  { key: 'two-main', repositoryId: 'two', repositoryName: 'Two', threadId: 'c', name: 'main', path: '/two' },
];

const item = (id: string, change: Partial<LibraryItem> = {}): LibraryItem => ({
  id,
  kind: 'file',
  state: 'saved',
  locationKey: 'one-main',
  title: id,
  relativePath: `docs/${id}.md`,
  updatedAt: 10,
  ...change,
});

describe('Library selection and classification', () => {
  it('filters generations by media type, counts each type from the search results, and finds them by canvas name', () => {
    const generation = (id: string, relativePath: string, change: Partial<LibraryItem> = {}) =>
      item(id, { kind: 'generation', title: `${id}${relativePath.slice(relativePath.lastIndexOf('.'))}`, relativePath, ...change });
    const generations = [
      generation('a', 'media/a.png'), generation('b', 'media/b.png'),
      generation('c', 'media/c.mp3', { label: 'Launch teaser' }), generation('d', 'media/d.mp4'),
    ];
    const tab = { ...filters, tab: 'generation' as const };
    const all = selectLibraryItems(generations, locations, tab);
    expect(all.mediaCounts).toEqual({ all: 4, image: 2, video: 1, audio: 1 });
    const audio = selectLibraryItems(generations, locations, { ...tab, media: 'audio' });
    expect(audio.generationGroups.flatMap(group => group.items.map(value => value.id))).toEqual(['c']);
    expect(audio.counts.generation).toBe(4);
    const found = selectLibraryItems(generations, locations, { ...tab, query: 'teaser', media: 'image' });
    expect(found.mediaCounts).toEqual({ all: 1, image: 0, video: 0, audio: 1 });
    expect(found.generationGroups).toEqual([]);
  });

  it('scopes generations by project and search, ignoring stale state filters without counting them as files or canvases', () => {
    const generations = [
      item('hero', { kind: 'generation', title: 'Hero.png', relativePath: 'generations/hero.png', updatedAt: 30 }),
      item('voice', { kind: 'generation', title: 'Voice.wav', relativePath: 'generations/voice.wav', state: 'draft', locationKey: 'one-feat' }),
      item('other', { kind: 'generation', locationKey: 'two-main', relativePath: 'generations/hero.png' }),
    ];
    const all = selectLibraryItems(generations, locations, { ...filters, tab: 'generation' });
    expect(all.counts).toEqual({ files: 0, generation: 3, artifact: 0, canvas: 0 });
    expect(all.stats).toMatchObject({ generationCount: 3, fileCount: 0, canvasCount: 0 });
    expect(all.projectSummaries[0]).toMatchObject({ generationCount: 2, canvasCount: 0 });
    expect(all.generationGroups.map(group => [group.repositoryName, group.items.length])).toEqual([['One', 2], ['Two', 1]]);
    const searched = selectLibraryItems(generations, locations, { ...filters, tab: 'generation', repositoryId: 'one', query: ' HERO ' });
    expect(searched.generationGroups[0]?.items.map(value => value.id)).toEqual(['hero']);
    expect(searched.counts.generation).toBe(1);
    const drafts = selectLibraryItems(generations, locations, { ...filters, tab: 'generation', state: 'draft' });
    expect(drafts.stateCounts).toEqual({ all: 3, saved: 2, draft: 1 });
    expect(drafts.generationGroups.map(group => group.items.map(value => value.id))).toEqual([['hero', 'voice'], ['other']]);
  });
  it('classifies markdown, .exec/.exe, and important files accurately', () => {
    const readme = item('readme', { title: 'README.md', relativePath: 'README.md' });
    const agents = item('agents', { title: 'AGENTS.md', relativePath: 'AGENTS.md' });
    const pkg = item('pkg', { title: 'package.json', relativePath: 'package.json' });
    const plan = item('plan', { title: 'plan.md', relativePath: '.exec/plans/auth/plan.md' });
    const binary = item('tool', { title: 'installer.exe', relativePath: 'bin/installer.exe' });
    const guide = item('guide', { title: 'guide.md', relativePath: 'docs/sub/guide.md' });

    expect(isMarkdownFile(readme)).toBe(true);
    expect(isImportantFile(readme)).toBe(true);
    expect(isImportantFile(agents)).toBe(true);
    expect(isImportantFile(pkg)).toBe(true);
    expect(isMarkdownFile(pkg)).toBe(false);

    expect(isExecFile(plan)).toBe(true);
    expect(isMarkdownFile(plan)).toBe(true);
    expect(isImportantFile(plan)).toBe(false);

    expect(isExecFile(binary)).toBe(true);
    expect(isMarkdownFile(guide)).toBe(true);
    expect(isImportantFile(guide)).toBe(false);
  });

  it('segregates items by project name and computes overview stats', () => {
    const items = [
      item('saved-artifact', { kind: 'artifact', relativePath: 'artifacts/a' }),
      item('draft-artifact', { kind: 'artifact', state: 'draft', relativePath: '.exec/artifacts/b' }),
      item('saved-canvas', { kind: 'canvas', relativePath: 'canvases/c' }),
      item('readme', { title: 'README.md', relativePath: 'README.md' }),
      item('plan', { title: 'plan.md', relativePath: '.exec/plans/login/plan.md' }),
      item('pkg', { title: 'package.json', relativePath: 'package.json' }),
      item('other-repo', { kind: 'artifact', locationKey: 'two-main', relativePath: 'artifacts/other' }),
    ];

    const all = selectLibraryItems(items, locations, filters);
    expect(all.counts).toEqual({ files: 3, generation: 0, artifact: 3, canvas: 1 });
    expect(all.stats).toMatchObject({
      projectCount: 2,
      worktreeCount: 3,
      fileCount: 3,
      markdownCount: 2,
      execCount: 1,
      artifactCount: 3,
      draftArtifactCount: 1,
      canvasCount: 1,
      draftCanvasCount: 0,
    });
    expect(all.artifactGroups.map(g => [g.repositoryName, g.items.length])).toEqual([
      ['One', 2],
      ['Two', 1],
    ]);

    const scoped = selectLibraryItems(items, locations, { ...filters, repositoryId: 'one' });
    expect(scoped.counts).toEqual({ files: 3, generation: 0, artifact: 2, canvas: 1 });
    expect(scoped.artifactGroups.map(g => g.repositoryName)).toEqual(['One']);
  });

  it('deduplicates identical project files across worktrees of the same repository', () => {
    const items = [
      item('readme-main', { title: 'README.md', relativePath: 'README.md', locationKey: 'one-main', updatedAt: 10 }),
      item('readme-feat', { title: 'README.md', relativePath: 'README.md', locationKey: 'one-feat', updatedAt: 20, open: true }),
    ];
    const selected = selectLibraryItems(items, locations, { ...filters, tab: 'files' });
    expect(selected.fileGroups[0]?.items).toHaveLength(1);
    expect(selected.fileGroups[0]?.items[0]?.id).toBe('readme-feat');

    const unixBackslash = [
      item('literal-backslash', { title: 'docs\\guide.md', relativePath: 'docs\\guide.md' }),
      item('nested-slash', { title: 'guide.md', relativePath: 'docs/guide.md' }),
    ];
    const preserved = selectLibraryItems(unixBackslash, locations, { ...filters, tab: 'files' });
    expect(preserved.fileGroups[0]?.items.map(i => i.relativePath)).toEqual([
      'docs\\guide.md',
      'docs/guide.md',
    ]);
  });

  it('filters project groups by search query and saved/draft state', () => {
    const items = [
      item('login-doc', { title: 'login.md', relativePath: 'docs/login.md' }),
      item('readme', { title: 'README.md', relativePath: 'README.md' }),
      item('saved-canvas', { kind: 'canvas', state: 'saved', objectId: 'cp_1' }),
      item('draft-canvas', { kind: 'canvas', state: 'draft', objectId: 'cp_2' }),
    ];
    const searched = selectLibraryItems(items, locations, { ...filters, tab: 'files', query: ' LOGIN ' });
    expect(searched.fileGroups[0]?.items.map(i => i.id)).toEqual(['login-doc']);

    const draftsOnly = selectLibraryItems(items, locations, { ...filters, tab: 'canvas', state: 'draft' });
    expect(draftsOnly.stateCounts).toEqual({ all: 2, saved: 1, draft: 1 });
    expect(draftsOnly.canvasGroups[0]?.items.map(i => i.id)).toEqual(['draft-canvas']);
  });
});
