import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [studioRoot, input, output] = process.argv.slice(2);
const Y = createRequire(join(studioRoot, 'package.json'))('yjs');
const doc = new Y.Doc();
Y.applyUpdate(doc, Buffer.from(JSON.parse(readFileSync(input, 'utf8')).update, 'base64'));
doc.getMap('settings').set('params', { image: { resolution: '2K', aspect_ratio: '1:1',
  fixtureA: 'a'.repeat(900000), fixtureB: 'b'.repeat(900000),
  fixtureC: 'c'.repeat(900000), fixtureD: 'd'.repeat(900000) } });
writeFileSync(output, Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'));
doc.destroy();
