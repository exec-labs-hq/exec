import type { Plugin } from 'vite';

const OPTIMIZED_DEP_PATH = '/node_modules/.vite/deps/';
const VERSIONED_QUERY = /[?&]v=[0-9a-f]+/;

/**
 * True for the pre-bundled dependency files Vite serves as `immutable`.
 * Vite marks every `?v=` URL (and anything under its dependency cache) as
 * cacheable for a year.
 */
export function isOptimizedDependencyRequest(url: string | undefined): boolean {
  return Boolean(url && (url.includes(OPTIMIZED_DEP_PATH) || VERSIONED_QUERY.test(url)));
}

/**
 * Development only: make the webview revalidate pre-bundled dependencies.
 *
 * Vite names a dependency's URL after the dependency list (`?v=<hash>`), not its
 * contents, and every clean re-optimization can emit different chunk files under
 * the same URL. With a one-year `immutable` header, WebKit's on-disk cache then
 * keeps serving chunks from an older build next to chunks from the current one.
 * `no-cache` keeps the ETag round trip (an unchanged file answers 304) but makes
 * the cache unable to outlive the dev server that wrote it. Production builds use
 * content-hashed filenames and are unaffected, so this plugin never applies there.
 */
export function devDependencyRevalidation(): Plugin {
  return {
    name: 'exec-dev-dependency-revalidation',
    apply: 'serve',
    configureServer(server) {
      // Registered directly (not returned), so it runs before Vite's transform middleware.
      server.middlewares.use((request, response, next) => {
        if (isOptimizedDependencyRequest(request.url)) {
          const setHeader = response.setHeader.bind(response);
          response.setHeader = (name, value) =>
            setHeader(name, name.toLowerCase() === 'cache-control' ? 'no-cache' : value);
        }
        next();
      });
    },
  };
}
