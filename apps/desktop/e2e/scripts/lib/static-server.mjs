import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

export function createStaticServer(distDir, fingerprint) {
  return createServer((req, res) => {
    const fail = (status) => { res.writeHead(status); res.end(); };
    async function serve() {
      if (!req.url || !['GET', 'HEAD'].includes(req.method)) return fail(405);
      let path;
      try { path = decodeURIComponent(req.url.split('?')[0]); }
      catch { return fail(400); }
      if (path.includes('\0')) return fail(400);
      if (path === '/__e2e_health__') {
        const body = JSON.stringify({ ok: true, service: 'exec-desktop-e2e', distDir, fingerprint });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      let target = resolve(distDir, `.${path.startsWith('/') ? path : `/${path}`}`);
      const inside = relative(distDir, target);
      if (inside === '..' || inside.startsWith('../') || isAbsolute(inside)) return fail(403);
      let info;
      try {
        info = await stat(target);
        if (info.isDirectory()) {
          target = path === '/' ? join(distDir, 'console.html') : join(target, 'index.html');
          info = await stat(target);
        }
      } catch (error) { return fail(error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : 500); }
      if (!info.isFile()) return fail(404);
      const headers = {
        'Content-Type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
        'Content-Length': String(info.size), 'Cache-Control': 'no-cache',
      };
      if (req.method === 'HEAD') { res.writeHead(200, headers); res.end(); return; }
      const stream = createReadStream(target);
      stream.once('error', (error) => {
        if (!res.headersSent) fail(error.code === 'ENOENT' ? 404 : 500);
        else res.destroy(error);
      });
      res.once('close', () => stream.destroy());
      stream.once('open', () => { res.writeHead(200, headers); stream.pipe(res); });
    }
    void serve().catch(() => { if (!res.headersSent) fail(500); else res.destroy(); });
  });
}
