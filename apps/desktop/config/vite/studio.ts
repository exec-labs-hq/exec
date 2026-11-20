import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AliasOptions, Plugin } from 'vite';

const PACKAGES = [
  'scene-graph', 'core', 'kiwi', 'fig', 'pen',
  'design-jsx', 'dom-css', 'emit', 'input', 'sync',
] as const;
const FONTS = [
  'Inter-Regular.ttf', 'Inter-Medium.ttf', 'Inter-SemiBold.ttf',
  'Inter-Bold.ttf', 'Inter-ExtraBold.ttf', 'NotoNaskhArabic-Regular.ttf',
] as const;
const VIDEO_VENDOR_FILES = [
  ['player.js', 'player.js'],
  ['hf-runtime.iife.js', 'hf-runtime.iife.js'],
  ['hyperframe.runtime.iife.js', 'hf-runtime.iife.js'],
  ['gsap.min.js', 'gsap.min.js'],
] as const;

/** Resolve the copied browser packages without importing privileged hosts. */
export function studioAliases(repositoryRoot: string): AliasOptions {
  const source = (name: string, file: string) =>
    path.join(repositoryRoot, 'packages/studio/packages', name, 'src', file);
  const execUi = (file: string) => path.join(repositoryRoot, 'packages/core/src/exec-ui', file);
  const video = (file: string) => path.join(repositoryRoot, 'packages/video/src', file);
  return [
    { find: /^@exec-core\/exec-ui$/, replacement: execUi('index.ts') },
    { find: /^@exec-core\/exec-ui\/(.+)$/, replacement: execUi('$1') },
    { find: /^exec-video$/, replacement: video('index.ts') },
    { find: /^exec-video\/(model|compile|export|motion|blocks|lint)$/, replacement: video('$1/index.ts') },
    { find: /^exec-video\/(.+)$/, replacement: video('$1') },
    { find: /^@exec-studio\/dom-css\/jsx-runtime$/, replacement: source('dom-css', 'import/jsx/runtime.ts') },
    { find: /^@exec-studio\/dom-css\/jsx-dev-runtime$/, replacement: source('dom-css', 'import/jsx/dev-runtime.ts') },
    { find: /^@exec-studio\/sync\/layer-tree$/, replacement: source('sync', 'tree/layer-tree.ts') },
    { find: /^@exec-studio\/sync\/tree\/(.+)$/, replacement: source('sync', 'shared-tree/$1') },
    ...PACKAGES.flatMap(name => [
      { find: new RegExp(`^#${name}/(.+)$`), replacement: source(name, '$1') },
      { find: new RegExp(`^@exec-studio/${name}$`), replacement: source(name, 'index.ts') },
      { find: new RegExp(`^@exec-studio/${name}/(.+)$`), replacement: source(name, '$1') },
    ]),
  ];
}

/** Fixed URLs retain copied FontManager paths and the single local WASM owner. */
export function studioAssets(repositoryRoot: string): Plugin {
  const studio = path.join(repositoryRoot, 'packages/studio');
  const videoVendor = path.join(repositoryRoot, 'packages/video/vendor');
  const playerBridge = path.join(
    repositoryRoot,
    'apps/desktop/ui/features/studio/timeline/runtime/player-frame-bridge.js',
  );
  const wasm = path.join(studio, 'node_modules/canvaskit-wasm/bin/canvaskit.wasm');
  const assets = new Map<string, { filename: string; source: string; mime: string }>();
  assets.set('/studio/canvaskit.wasm', {
    filename: 'studio/canvaskit.wasm', source: wasm, mime: 'application/wasm',
  });
  for (const [servedName, vendorFile] of VIDEO_VENDOR_FILES) {
    assets.set(`/studio/video/${servedName}`, {
      filename: `studio/video/${servedName}`,
      source: path.join(videoVendor, vendorFile),
      mime: 'text/javascript',
    });
  }
  assets.set('/studio/video/player-bridge.js', {
    filename: 'studio/video/player-bridge.js',
    source: playerBridge,
    mime: 'text/javascript',
  });
  for (const face of FONTS) {
    const source = path.join(studio, 'packages/core/assets', face);
    assets.set(`/studio/fonts/${face}`, { filename: `studio/fonts/${face}`, source, mime: 'font/ttf' });
    assets.set(`/${face}`, { filename: face, source, mime: 'font/ttf' });
  }
  return {
    name: 'studio-browser-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') return next();
        const asset = assets.get(request.url?.split('?')[0] ?? '');
        if (!asset) return next();
        void readFile(asset.source).then(bytes => {
          response.setHeader('Content-Type', asset.mime);
          response.setHeader('Content-Length', bytes.byteLength);
          response.setHeader('Cache-Control', 'max-age=31536000, immutable');
          response.end(request.method === 'HEAD' ? undefined : bytes);
        }, next);
      });
    },
    async generateBundle() {
      for (const asset of assets.values()) {
        this.emitFile({ type: 'asset', fileName: asset.filename, source: await readFile(asset.source) });
      }
    },
  };
}
