import topLevelAwait from 'vite-plugin-top-level-await';
import { transformWithEsbuild, type Plugin } from 'vite';
import { lowerStudioLayoutWithMaps, publishStudioLayoutMap } from './studio-layout-maps.js';

/** Preserve the browser floor while copied Yoga initializes asynchronously. */
export function studioLayoutInitialization(target: 'safari13' | 'chrome105'): Plugin {
  const base = topLevelAwait();
  const configure = base.config;
  const generate = base.generateBundle;
  if (typeof configure !== 'function' || typeof generate !== 'function') {
    throw new Error('The Canvas module initialization plugin has incompatible hooks.');
  }
  let minify = false;
  return {
    ...base,
    name: 'studio-layout-initialization',
    async config(config, environment) {
      const build = config.build ?? (config.build = {});
      const original = build.minify;
      minify = original !== false;
      // SWC's compact printer emits invalid NUL-plus-digit template escapes.
      // Lower targets and minify through esbuild after its asynchronous rewrite.
      build.minify = false;
      try { return await configure.call(this, config, environment); }
      finally { build.minify = original; }
    },
    async generateBundle(options, bundle, isWrite) {
      if (options.format !== 'es') return;
      if (options.sourcemap) await lowerStudioLayoutWithMaps(bundle);
      else await generate.call(this, options, bundle, isWrite);
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        const source = options.sourcemap
          ? chunk.code.replace(/\n\/\/# sourceMappingURL=[^\r\n]*\s*$/, '\n') : chunk.code;
        const transformed = await transformWithEsbuild(source, chunk.fileName, {
          target, format: 'esm', minify, sourcemap: Boolean(options.sourcemap),
        }, options.sourcemap ? chunk.map ?? undefined : undefined);
        chunk.code = transformed.code;
        if (options.sourcemap && chunk.map) {
          Object.assign(chunk.map, transformed.map);
          publishStudioLayoutMap(chunk, options.sourcemap, bundle);
        } else chunk.map = null;
      }
    },
  };
}
