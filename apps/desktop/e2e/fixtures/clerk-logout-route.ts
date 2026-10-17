/** Mirrors native auth/logout_request.rs after the SDK rewrites its logical HTTP method. */
export function isAllowedClerkLogout(method: string, url: URL): boolean {
  const overrides = url.searchParams.getAll('_method');
  if (overrides.length > 1) return false;
  const deletion = (method === 'DELETE' && overrides.length === 0)
    || (method === 'POST' && overrides[0] === 'DELETE');
  const post = method === 'POST' && overrides.length === 0;
  const path = url.pathname;
  if (path === '/v1/client' || path === '/v1/client/sessions') return deletion;
  if (/^\/v1\/client\/[A-Za-z0-9_-]{1,256}\/sessions$/.test(path)) return deletion;
  return post && /^\/v1\/client\/sessions\/[A-Za-z0-9_-]{1,256}\/remove$/.test(path);
}
