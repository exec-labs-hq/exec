/* This script AND its message handler exist only in Exec's isolated WKContentWorld.
 * Event.isTrusted is set by WebKit. Page scripts cannot call this world's channel,
 * replace its built-ins, or turn synthetic click/dispatchEvent into trusted input.
 * Keyboard activation of a link also produces a trusted click.
 */
(function () {
  'use strict';
  const send = window.webkit.messageHandlers.execArtifactLink.postMessage.bind(
    window.webkit.messageHandlers.execArtifactLink,
  );
  document.addEventListener('click', function (event) {
    if (!event.isTrusted || event.button !== 0 || event.altKey) return;
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
    if (!anchor || anchor.hasAttribute('download')) return;
    let url;
    try { url = new URL(anchor.href, document.baseURI); } catch (_) { return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    event.preventDefault();
    if (url.href.length <= 8192) send(url.href);
  }, true);
})();
