import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { expect, test } from 'vitest';

test('zero-size ICNS blocks cannot loop or exhaust an image worker', async () => {
  const require = createRequire(import.meta.url);
  const parser = require.resolve('image-size');
  const source = `
    const {parentPort} = require('node:worker_threads');
    const parser = require(${JSON.stringify(parser)});
    const bytes = Buffer.alloc(16);
    bytes.write('icns', 0); bytes.writeUInt32BE(16, 4); bytes.write('icp4', 8);
    try { (parser.imageSize || parser.default || parser)(bytes); parentPort.postMessage('returned'); }
    catch { parentPort.postMessage('invalid'); }
  `;
  const worker = new Worker(source, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 16 } });
  try {
    const outcome = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Image parser did not finish')), 2_000);
      worker.once('message', (value: string) => { clearTimeout(timer); resolve(value); });
      worker.once('error', (error) => { clearTimeout(timer); reject(error); });
      worker.once('exit', (code) => { if (code) { clearTimeout(timer); reject(new Error(`Image parser worker exited ${code}`)); } });
    });
    expect(outcome).toBe('invalid');
  } finally { await worker.terminate(); }
});
