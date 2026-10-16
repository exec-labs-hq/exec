import { expect, test } from 'vitest';
import { needsArtifactName } from '../model/artifact-name.js';

test('blank and placeholder names need a real one; real names, even ones containing "untitled", do not', () => {
  for (const name of ['', '   ', 'Untitled', 'untitled artifact', 'Untitled 2', ' UNTITLED ']) {
    expect(needsArtifactName(name), name).toBe(true);
  }
  for (const name of ['Auth flow', 'The untitled project', 'Untitledness', 'Q3 review']) {
    expect(needsArtifactName(name), name).toBe(false);
  }
});
