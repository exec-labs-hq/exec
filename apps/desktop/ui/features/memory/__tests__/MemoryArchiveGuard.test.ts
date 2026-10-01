import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const memoryFiles = [
  resolve(process.cwd(), 'ui/features/memory/api/client.ts'),
  resolve(process.cwd(), 'ui/features/memory/components/MemoryRow.tsx'),
  resolve(process.cwd(), 'ui/features/memory/screens/MemoryDetailScreen.tsx'),
];

describe('Memory archive guard', () => {
  it('does not expose a permanent-memory deletion action in the Console', async () => {
    const sources = await Promise.all(memoryFiles.map((file) => readFile(file, 'utf8')));
    const source = sources.join('\n');

    expect(source).not.toContain('deleteMemory');
    expect(source).not.toContain('memory_delete');
    expect(source).not.toContain('Delete this memory');
    expect(source).not.toContain('Permanently remove');
  });
});
