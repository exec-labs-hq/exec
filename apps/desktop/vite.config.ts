/**
 * Vite config - multi-page React build, one HTML entry per window
 * (console/auth), tuned for Tauri per the official Vite guide.
 * Why: Tauri opens each window at a plain URL; there is no client router, so
 * every window must be its own page in both dev and production builds.
 * How it fits: `npm run tauri dev` starts this server; tauri.conf.json points
 * its devUrl at http://localhost:5173 and each window at /<page>/.
 */
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { canvasQaBuildOptions } from './config/vite/canvas-performance-qa.js';
import react from '@vitejs/plugin-react';
import { devAllowedFsRoots, devDependencyRevalidation } from './config/vite/dev-dependency-cache.js';
import { studioLayoutInitialization } from './config/vite/studio-layout.js';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { studioAliases, studioAssets } from './config/vite/studio.js';

// Material Icon Theme ships ~1250 tiny SVGs. Rather than feeding them all
// through Rollup (an asset per file), we serve them verbatim under
// /material-icons/ - from node_modules in dev, and copied into dist at build.
// The UI fetches only the icons it actually renders (see ui/features/workspace/files/model/material-icons).
function materialIcons(outputRoot: string): Plugin {
  const iconsDir = fileURLToPath(new URL('node_modules/material-icon-theme/icons', import.meta.url));
  const manifestFile = fileURLToPath(new URL('node_modules/material-icon-theme/dist/material-icons.json', import.meta.url));
  const prefix = '/material-icons/';
  let resolvedRoot = outputRoot;
  return {
    name: 'material-icons-assets',
    configResolved(resolved) {
      resolvedRoot = path.resolve(resolved.root, resolved.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith(prefix)) return next();
        const name = decodeURIComponent(req.url.slice(prefix.length).split('?')[0] ?? '');
        if (!/^[a-zA-Z0-9._-]+\.svg$/.test(name)) return next();
        fs.readFile(path.join(iconsDir, name), (err, buf) => {
          if (err) { next(); return; }
          res.setHeader('Content-Type', 'image/svg+xml');
          res.setHeader('Cache-Control', 'max-age=31536000, immutable');
          res.end(buf);
        });
      });
    },
    closeBundle() {
      const raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
      const vals = (key: string) => Object.values((raw[key] ?? {}) as Record<string, string>);
      const names = new Set<string>([
        ...[raw.file, raw.folder, raw.folderExpanded].filter((v): v is string => typeof v === 'string'),
        ...vals('fileNames'), ...vals('fileExtensions'), ...vals('folderNames'), ...vals('folderNamesExpanded'),
      ]);
      const out = path.join(resolvedRoot, 'material-icons');
      fs.rmSync(out, { recursive: true, force: true });
      fs.mkdirSync(out, { recursive: true });
      for (const name of [...names].sort()) {
        if (!/^[a-zA-Z0-9._-]+$/.test(name)) continue;
        const src = path.join(iconsDir, `${name}.svg`);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, `${name}.svg`));
      }
    },
  };
}

/**
 * Serves PDF.js character maps and standard fonts from the application itself.
 *
 * Without these, PDF.js silently falls back to substitute glyphs for any text
 * outside the Latin range, so a Japanese, Korean, Chinese or Arabic document
 * renders as boxes. Its default is to fetch them from a CDN, which would be both
 * a network dependency for reading a local file and a way for the act of opening
 * a document to tell someone else that you opened it.
 *
 * Copied verbatim rather than bundled: they are thousands of small binary
 * lookup tables that Rollup would turn into thousands of emitted assets.
 */
function pdfjsAssets(outputRoot: string): Plugin {
  const packageDir = fileURLToPath(new URL('node_modules/pdfjs-dist', import.meta.url));
  const directories = ['cmaps', 'standard_fonts'] as const;
  const prefix = '/pdfjs/';
  let resolvedRoot = outputRoot;
  return {
    name: 'pdfjs-assets',
    configResolved(resolved) {
      resolvedRoot = path.resolve(resolved.root, resolved.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith(prefix)) return next();
        const relative = decodeURIComponent(req.url.slice(prefix.length).split('?')[0] ?? '');
        // Anchored to a known directory and a flat file name, so no request can
        // traverse out of the package.
        if (!/^(?:cmaps|standard_fonts)\/[a-zA-Z0-9._-]+$/.test(relative)) return next();
        fs.readFile(path.join(packageDir, relative), (err, buf) => {
          if (err) { next(); return; }
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Cache-Control', 'max-age=31536000, immutable');
          res.end(buf);
        });
      });
    },
    closeBundle() {
      for (const directory of directories) {
        fs.cpSync(
          path.join(packageDir, directory),
          path.join(resolvedRoot, 'pdfjs', directory),
          { recursive: true },
        );
      }
    },
  };
}

/** Serves the official local harness browser icons in development and bundles them for Tauri. */
function harnessAssets(outputRoot: string): Plugin {
  const assetsDir = path.join(repoRoot, 'assets', 'harnesses');
  const prefix = '/harness-assets/';
  let resolvedRoot = outputRoot;
  return {
    name: 'harness-assets',
    configResolved(resolved) {
      resolvedRoot = path.resolve(resolved.root, resolved.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith(prefix)) return next();
        const name = decodeURIComponent(req.url.slice(prefix.length).split('?')[0] ?? '');
        if (!/^[a-zA-Z0-9._-]+\.(?:svg|ico|png)$/.test(name)) return next();
        fs.readFile(path.join(assetsDir, name), (err, buf) => {
          if (err) { next(); return; }
          const contentType = name.endsWith('.svg')
            ? 'image/svg+xml'
            : name.endsWith('.png')
              ? 'image/png'
              : 'image/x-icon';
          res.setHeader('Content-Type', contentType);
          res.setHeader('Cache-Control', 'max-age=31536000, immutable');
          res.end(buf);
        });
      });
    },
    closeBundle() {
      const output = path.join(resolvedRoot, 'harness-assets');
      fs.cpSync(assetsDir, output, { recursive: true });
    },
  };
}

// package.json is "type": "module", so this config loads as ESM - no __dirname.
const page = (name: string) => fileURLToPath(new URL(`ui/${name}/index.html`, import.meta.url));
const consolePage = fileURLToPath(new URL('ui/console.html', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// Set when running on iOS physical devices / remote dev; Tauri injects it.
const host = process.env.TAURI_DEV_HOST;

// Decision: root = 'ui'. With the project root at ui/, dev URLs are exactly
// /console.html, /auth/, /companion/ - identical
// to the relative paths in the built dist/, so Tauri's
// window URLs never change between dev and release. outDir is ../dist relative
// to that root, i.e. apps/desktop/dist at the repo level.
export default defineConfig(({ command, mode }) => {
  const qa = canvasQaBuildOptions(process.env, command);
  const hermeticOss = mode === 'oss' || process.env.EXEC_OSS_HERMETIC === '1';
  const env = mode === 'test' || hermeticOss ? {} : loadEnv(mode, repoRoot, '');
  // One switch configures every layer: `EXEC_OSS_MODE=true` reaches this bundle, the Rust shell, the
  // daemon and the Go API alike. Hermetic OSS builds ignore .env and seal OSS mode unconditionally.
  const rawOssMode = mode === 'test'
    ? (process.env.VITE_EXEC_OSS_MODE ?? '')
    : (process.env.VITE_EXEC_OSS_MODE ?? process.env.EXEC_OSS_MODE ?? env.VITE_EXEC_OSS_MODE ?? env.EXEC_OSS_MODE ?? '');
  const ossMode = hermeticOss ? true : /^(1|true)$/i.test(rawOssMode.trim());
  const outputRoot = qa.frontendOutDir ?? fileURLToPath(new URL('dist', import.meta.url));
  return {
  root: 'ui',
  define: {
    __EXEC_CANVAS_PERFORMANCE_QA__: JSON.stringify(qa.enabled),
    __EXEC_OSS_MODE__: JSON.stringify(ossMode),
    ...(hermeticOss ? {
      'import.meta.env.VITE_EXEC_OSS_MODE': JSON.stringify('true'),
      'import.meta.env.VITE_CLERK_PUBLISHABLE_KEY': JSON.stringify(''),
      'import.meta.env.VITE_DESKTOP_PERMISSION_BYPASS': JSON.stringify(''),
      'import.meta.env.VITE_EXEC_FORCE_ONBOARDING': JSON.stringify(''),
      'import.meta.env.VITE_AUTH_DIAG': JSON.stringify(''),
    } : {}),
  },
  // Load the repo-root .env during local development; disable .env loading completely in hermetic OSS builds.
  envDir: hermeticOss ? false : repoRoot,
  // pages and compiles ui/styles/index.css, our single token/@theme source.
  plugins: [react(), tailwindcss(), materialIcons(outputRoot), harnessAssets(outputRoot), pdfjsAssets(outputRoot), studioAssets(repoRoot), studioLayoutInitialization(process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13'), devDependencyRevalidation()],
  resolve: { alias: studioAliases(repoRoot), dedupe: ['yjs', 'lib0'] },
  // Tauri prints its own build output; don't wipe it from the terminal.
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true, // tauri.conf.json hardcodes the devUrl - fail loudly, never drift
    // Bind IPv4 loopback explicitly. With `false`, Vite listens on "localhost",
    // which Node can resolve to IPv6 ::1; tauri then polls http://localhost:5173
    // over IPv4 127.0.0.1, never connects, and waits forever for the dev server.
    // Pinning 127.0.0.1 keeps both sides on the same stack. TAURI_DEV_HOST still
    // overrides for remote/mobile device development.
    host: host || '127.0.0.1',
    // HMR over a fixed ws port when developing against a remote/mobile device.
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    // The Rust side rebuilds via cargo, not vite - watching it would loop dev restarts.
    watch: { ignored: ['**/src-tauri/**'] },
    fs: { allow: devAllowedFsRoots(repoRoot) },
  },
  // Only these env vars leak into the webview bundle (no accidental secret exposure).
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    // Tauri uses Chromium on Windows and WebKit on macOS/Linux - target the floor of each.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    // Debug builds: readable output + sourcemaps; release: minified.
    minify: process.env.TAURI_ENV_DEBUG ? false : 'esbuild',
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    outDir: qa.frontendOutDir ?? '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        console: consolePage,
        auth: page('auth'),
        companion: page('companion'),
      },
      output: {
        // Three pages would otherwise each bundle their own React copy (~45 kB gzip x3).
        // Heavy feature engines stay in dedicated async chunks so cold Console boot never preloads them.
        manualChunks(id) {
          const normalizedId = id.replaceAll('\\', '/');
          if (
            normalizedId === '\0commonjsHelpers.js' ||
            normalizedId.startsWith('\0vite/') ||
            normalizedId.includes('/node_modules/react/') ||
            normalizedId.includes('/node_modules/react-dom/') ||
            normalizedId.includes('/node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (
            normalizedId.includes('/node_modules/monaco-editor/') ||
            normalizedId.includes('/node_modules/@monaco-editor/')
          ) {
            return 'vendor-monaco';
          }
          if (normalizedId.includes('/node_modules/@xterm/')) {
            return 'vendor-xterm';
          }
          if (normalizedId.includes('/node_modules/pdfjs-dist/')) {
            return 'vendor-pdfjs';
          }
          if (normalizedId.includes('/node_modules/katex/')) {
            return 'vendor-katex';
          }
          if (normalizedId.includes('/node_modules/pele/')) {
            return 'vendor-mermaid';
          }
          if (
            normalizedId.includes('/node_modules/canvaskit-wasm/') ||
            normalizedId.includes('/node_modules/yoga-layout/')
          ) {
            return 'studio-engine';
          }
          if (
            normalizedId.includes('/node_modules/@hyperframes/') ||
            normalizedId.includes('/node_modules/gsap/')
          ) {
            return 'vendor-video-player';
          }
          return undefined;
        },
      },
    },
  },
  };
});
