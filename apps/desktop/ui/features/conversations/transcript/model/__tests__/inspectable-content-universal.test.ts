import { describe, expect, it } from 'vitest';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { inspectableContent } from '../harness-transcript/content.js';

function block(overrides: Partial<HarnessContentBlock>): HarnessContentBlock {
  return {
    id: 'b1',
    blockKey: 'k',
    ordinal: 0,
    contentModelVersion: 1,
    semanticType: 'tool.output',
    relation: null,
    label: null,
    mediaType: null,
    revision: 1,
    storage: { kind: 'inline_text', text: '' },
    metadata: null,
    complete: true,
    contentSha256: null,
    byteCount: null,
    ...overrides,
  };
}

describe('inspectable content forwards any semantic type, dropping only remote artifacts', () => {
  it('shows an unknown vendor semantic type instead of dropping it', () => {
    const result = inspectableContent(block({
      semanticType: 'vendor.somethingBrandNew',
      storage: { kind: 'inline_text', text: 'a future field' },
    }));
    expect(result).toBe('a future field');
  });

  it('shows unknown inline json', () => {
    const result = inspectableContent(block({
      semanticType: 'vendor.blob',
      storage: { kind: 'inline_json', value: { a: 1 } },
    }));
    expect(result).toBe(JSON.stringify({ a: 1 }, null, 2));
  });

  it('still defers a remote artifact to its streaming viewer', () => {
    const result = inspectableContent(block({
      semanticType: 'vendor.blob',
      storage: { kind: 'artifact', artifactId: 'art_1' },
    }));
    expect(result).toBeNull();
  });
});
