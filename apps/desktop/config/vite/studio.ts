import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AliasOptions, Plugin } from 'vite';
import { guardStudioVideoSandbox } from './studio-video-sandbox.js';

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
  ['exec-kit.iife.js', 'exec-kit.iife.js'],
] as const;

const EXEC_KIT_FALLBACK = Buffer.from(
  '(function(){var g=globalThis;g.ExecKit=g.ExecKit||{param:function(k,f){var c=g.__execActiveComp,m=g.__hfVariablesByComp;return m&&c&&m[c]&&Object.prototype.hasOwnProperty.call(m[c],k)?m[c][k]:f;}};})();\n',
  'utf8',
);

async function readStudioAsset(source: string): Promise<Buffer> {
  try {
    return guardStudioVideoSandbox(path.basename(source), await readFile(source));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT' && source.endsWith('exec-kit.iife.js')) {
      return EXEC_KIT_FALLBACK;
    }
    throw error;
  }
}

/** Resolve the copied browser packages without importing privileged hosts. */
export function studioAliases(repositoryRoot: string): AliasOptions {
  const source = (name: string, file: string) =>
    path.join(repositoryRoot, 'packages/studio/packages', name, 'src', file);
  const execUi = (file: string) => path.join(repositoryRoot, 'packages/core/src/exec-ui', file);
  const video = (file: string) => path.join(repositoryRoot, 'packages/editor/src', file);
  return [
    { find: /^@exec-core\/exec-ui$/, replacement: execUi('index.ts') },
    { find: /^@exec-core\/exec-ui\/(.+)$/, replacement: execUi('$1') },
    { find: /^exec-video$/, replacement: video('index.ts') },
    { find: /^exec-video\/(model|compile|export|motion|blocks|templates|lint|scene3d)$/, replacement: video('$1/index.ts') },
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
  const videoVendor = path.join(repositoryRoot, 'packages/editor/vendor');
  const playerMotionVm = path.join(
    repositoryRoot,
    'apps/desktop/ui/features/studio/timeline/runtime/player-motion-vm.js',
  );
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
  assets.set('/studio/video/player-motion-vm.js', {
    filename: 'studio/video/player-motion-vm.js',
    source: playerMotionVm,
    mime: 'text/javascript',
  });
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
  const video = path.join(repositoryRoot, 'packages/editor');
  const licenseDir = path.join(video, 'licenses');
  const licenseFiles = readdirSync(licenseDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.txt'))
    .map(entry => `licenses/${entry.name}`);
  for (const file of ['UPSTREAM.md', ...licenseFiles]) {
    const filename = `studio/video/${file}`;
    assets.set(`/${filename}`, { filename, source: path.join(video, file), mime: 'text/plain' });
  }
  const blocks = path.join(video, 'src/blocks');
  for (const entry of readdirSync(blocks, { withFileTypes: true })) {
    const entrySource = path.join(blocks, entry.name, 'entry.ts');
    const source = path.join(blocks, entry.name, 'preview.png');
    if (!entry.isDirectory() || !existsSync(entrySource) || !existsSync(source)) continue;
    if (readFileSync(entrySource, 'utf8').includes('previewPending: true')) continue;
    const served = `studio/video/blocks/${entry.name}/preview.png`;
    assets.set(`/${served}`, { filename: served, source, mime: 'image/png' });
  }
  return {
    name: 'studio-browser-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') return next();
        const asset = assets.get(request.url?.split('?')[0] ?? '');
        if (!asset) return next();
        void readStudioAsset(asset.source).then(bytes => {
          response.setHeader('Content-Type', asset.mime);
          response.setHeader('Content-Length', bytes.byteLength);
          const isPreviewScript = asset.filename.startsWith('studio/video/') && asset.mime === 'text/javascript';
          response.setHeader('Cache-Control', isPreviewScript ? 'no-store' : 'max-age=31536000, immutable');
          response.end(request.method === 'HEAD' ? undefined : bytes);
        }, next);
      });
    },
    async generateBundle() {
      for (const asset of assets.values()) {
        this.emitFile({ type: 'asset', fileName: asset.filename, source: await readStudioAsset(asset.source) });
      }
    },
  };
}
