import { createRequire } from 'node:module';
import path from 'node:path';
import remapping from '@ampproject/remapping';
import type { OutputBundle, OutputChunk, OutputOptions } from 'rollup';

const require = createRequire(import.meta.url);
const directory = path.resolve(path.dirname(require.resolve('vite-plugin-top-level-await')), '../dist');
const version: unknown = require(path.join(directory, '../package.json')).version;
if (version !== '1.6.0') throw new Error('The Canvas module initialization version is incompatible.');
const { parseBundleInfo } = require(path.join(directory, 'bundle-info.js')) as
  typeof import('../../node_modules/vite-plugin-top-level-await/dist/bundle-info.js');
const { transformModule } = require(path.join(directory, 'transform.js')) as
  typeof import('../../node_modules/vite-plugin-top-level-await/dist/transform.js');
const { DEFAULT_OPTIONS } = require(path.join(directory, 'options.js')) as
  typeof import('../../node_modules/vite-plugin-top-level-await/dist/options.js');
const swc = require(path.join(directory, 'swc.js')) as Pick<typeof import('@swc/core'), 'parseSync' | 'printSync'>;

/** Reuse the pinned lowering algorithm while retaining its original AST spans. */
export async function lowerStudioLayoutWithMaps(bundle: OutputBundle): Promise<void> {
  const asts: Record<string, ReturnType<typeof swc.parseSync>> = {};
  // The graph walker needs each AST once, not an eagerly retained whole bundle.
  for (const [name, item] of Object.entries(bundle)) {
    if (item.type !== 'chunk') continue;
    Object.defineProperty(asts, name, { enumerable: true,
      get: () => swc.parseSync(item.code, { syntax: 'ecmascript', target: 'es2022' }) });
  }
  const information = await parseBundleInfo(asts);
  for (const [name, item] of Object.entries(bundle)) {
    if (item.type !== 'chunk' || !information[name]?.transformNeeded) continue;
    if (!item.map) throw new Error('The Canvas debug chunk has no source map owner.');
    const printed = swc.printSync(
      transformModule(item.code, asts[name]!, name, information, DEFAULT_OPTIONS),
      { minify: false, sourceMaps: true },
    );
    if (!printed.map) throw new Error('The Canvas module initialization map is missing.');
    const generated = JSON.parse(printed.map);
    generated.sources = [item.fileName];
    // Preserve Rollup's SourceMap methods, including external and inline output.
    Object.assign(item.map, remapping([generated, item.map], () => null));
    item.code = printed.code;
  }
}

/** Rollup creates map assets before generateBundle; publish the final map too. */
export function publishStudioLayoutMap(
  chunk: OutputChunk, mode: OutputOptions['sourcemap'], bundle: OutputBundle,
): void {
  if (!chunk.map) throw new Error('The Canvas debug chunk has no source map owner.');
  if (mode === 'inline') {
    chunk.code += `\n//# sourceMappingURL=${chunk.map.toUrl()}\n`;
    return;
  }
  const filename = chunk.sourcemapFileName;
  const asset = filename ? bundle[filename] : undefined;
  if (!filename || asset?.type !== 'asset') throw new Error('The Canvas debug map asset is missing.');
  asset.source = chunk.map.toString();
  if (mode !== 'hidden')
    chunk.code += `\n//# sourceMappingURL=${encodeURI(path.posix.relative(path.posix.dirname(chunk.fileName), filename))}\n`;
}
