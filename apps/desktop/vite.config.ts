/**
 * Vite config — multi-page React build, one HTML entry per window
 * (overlay/console/toast/onboarding), tuned for Tauri per the official Vite guide.
 * Why: Tauri opens each window at a plain URL; there is no client router, so
 * every window must be its own page in both dev and production builds.
 * How it fits: `npm run tauri dev` starts this server; tauri.conf.json points
 * its devUrl at http://localhost:5173 and each window at /<page>/.
 */
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Material Icon Theme ships ~1250 tiny SVGs. Rather than feeding them all
// through Rollup (an asset per file), we serve them verbatim under
// /material-icons/ — from node_modules in dev, and copied into dist at build.
// The UI fetches only the icons it actually renders (see ui/console/material-icons).
function materialIcons(): Plugin {
  const iconsDir = fileURLToPath(new URL('node_modules/material-icon-theme/icons', import.meta.url));
  const prefix = '/material-icons/';
  return {
    name: 'material-icons-assets',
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
      const out = fileURLToPath(new URL('dist/material-icons', import.meta.url));
      fs.cpSync(iconsDir, out, { recursive: true });
    },
  };
}

// package.json is "type": "module", so this config loads as ESM — no __dirname.
const page = (name: string) => fileURLToPath(new URL(`ui/${name}/index.html`, import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// Set when running on iOS physical devices / remote dev; Tauri injects it.
const host = process.env.TAURI_DEV_HOST;

// Decision: root = 'ui'. With the project root at ui/, dev URLs are exactly
// /overlay/, /console/, /toast/, /onboarding/ (vite serves ui/overlay/index.html at
// /overlay/) — identical to the relative paths in the built dist/, so Tauri's
// window URLs never change between dev and release. outDir is ../dist relative
// to that root, i.e. apps/desktop/dist at the repo level.
export default defineConfig({
  root: 'ui',
  // Load the repo-root .env. The root file is the single local-development env
  // source for core, sidecar, desktop UI, and OAuth starter config. Only
  // VITE_-prefixed keys reach the browser bundle (envPrefix below).
  envDir: repoRoot,
  // tailwindcss(): Tailwind v4 has no config file — the Vite plugin scans the
  // pages and compiles ui/styles/index.css, our single token/@theme source.
  plugins: [react(), tailwindcss(), materialIcons()],
  // Tauri prints its own build output; don't wipe it from the terminal.
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true, // tauri.conf.json hardcodes the devUrl — fail loudly, never drift
    host: host || false,
    // HMR over a fixed ws port when developing against a remote/mobile device.
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    // The Rust side rebuilds via cargo, not vite — watching it would loop dev restarts.
    watch: { ignored: ['**/src-tauri/**'] },
  },
  // Only these env vars leak into the webview bundle (no accidental secret exposure).
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    // Tauri uses Chromium on Windows and WebKit on macOS/Linux — target the floor of each.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    // Debug builds: readable output + sourcemaps; release: minified.
    minify: process.env.TAURI_ENV_DEBUG ? false : 'esbuild',
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        overlay: page('overlay'),
        console: page('console'),
        toast: page('toast'),
        onboarding: page('onboarding'),
        auth: page('auth'),
      },
      output: {
        // Four pages would otherwise each bundle their own React copy (~45 kB gzip ×4).
        // One shared vendor chunk keeps it a single cached download.
        manualChunks: {
          // react-dom/client listed explicitly so the client-renderer internals land in
          // this chunk (not an unintuitively-named sibling split off a hook module).
          'react-vendor': ['react', 'react-dom', 'react-dom/client'],
        },
      },
    },
  },
});
