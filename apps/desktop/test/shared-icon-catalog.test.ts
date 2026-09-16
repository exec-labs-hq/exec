import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const facade = read('../ui/components/icons/index.ts');
const publicPort = read('../ui/components/icons/catalog/public.ts');
const catalog = [
  read('../ui/components/icons/catalog/navigation.ts'),
  read('../ui/components/icons/catalog/workspace.ts'),
  read('../ui/components/icons/catalog/documents.ts'),
] as const;

function glyphNames(source: string): string[] {
  return [...source.matchAll(/\b([A-Z][A-Za-z0-9]*Glyph)\b/g)].map((match) => match[1]!);
}

function exportedGlyphNames(source: string): string[] {
  return [...source.matchAll(/^export const ([A-Z][A-Za-z0-9]*Glyph): IconType = \w+;$/gm)]
    .map((match) => match[1]!);
}

test('the shared icon catalog preserves every glyph export behind the compatibility path', () => {
  const leafNames = catalog.flatMap(exportedGlyphNames).sort();
  const publicNames = [...new Set(glyphNames(publicPort))].sort();

  assert.match(facade, /from '\.\/catalog\/public\.js'/);
  assert.doesNotMatch(facade, /lucide-react|IconType|export const/);
  assert.equal(new Set(leafNames).size, leafNames.length, 'a glyph must have one final owner');
  assert.deepEqual(publicNames, leafNames, 'the public port must retain every legacy glyph name');
  for (const source of catalog) {
    assert.doesNotMatch(source, /console\/|shared\/ipc|className|style=/);
  }
});

test('the final catalog keeps identity-sensitive glyph mappings', () => {
  const [navigation, workspace, documents] = catalog;

  for (const [source, name, icon] of [
    [navigation, 'SkillsGlyph', 'Sparkles'],
    [navigation, 'TeamGlyph', 'Users'],
    [navigation, 'PriorityUrgentGlyph', 'CircleAlert'],
    [workspace, 'ConversationsGlyph', 'History'],
    [workspace, 'PlanGlyph', 'ListTodo'],
    [workspace, 'ReasoningGlyph', 'SlidersHorizontal'],
    [workspace, 'FolderOpenGlyph', 'FolderOpen'],
    [documents, 'CommentModeGlyph', 'MessageSquare'],
    [documents, 'BrainstormModeGlyph', 'WandSparkles'],
    [documents, 'ReviewGlyph', 'Eye'],
  ] as const) {
    assert.match(source, new RegExp(`export const ${name}: IconType = ${icon};`));
  }
});
