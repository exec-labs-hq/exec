// Focused executable regression for the actual isolated-world user script.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
let handle;
const sent = [];
class HTMLAnchorElement {
  constructor(href, download = false) { this.href = href; this.download = download; }
  hasAttribute(name) { return name === 'download' && this.download; }
}
vm.runInNewContext(fs.readFileSync(new URL('./links.js', import.meta.url), 'utf8'), {
  window: { webkit: { messageHandlers: { execArtifactLink: { postMessage: (url) => sent.push(url) } } } },
  document: { baseURI: 'exec-page://origin/index.html', addEventListener: (name, fn) => { assert.equal(name, 'click'); handle = fn; } },
  URL, HTMLAnchorElement,
});
function click(href, isTrusted, options = {}) {
  let prevented = false;
  handle({ isTrusted, button: 0, altKey: false,
    composedPath: () => [new HTMLAnchorElement(href, options.download)],
    preventDefault: () => { prevented = true; }, ...options });
  return prevented;
}
assert.equal(click('https://example.com/script', false), false);
assert.equal(click('https://example.com/dispatch', false), false);
assert.equal(click('javascript:alert(1)', true), false);
assert.equal(click('tauri://localhost/', true), false);
assert.equal(click('https://example.com/file', true, { download: true }), false);
assert.equal(click('https://example.com/docs', true), true);
assert.deepEqual(sent, ['https://example.com/docs']);
assert.equal(click('https://example.com/' + 'x'.repeat(9000), true), true);
assert.equal(sent.length, 1);
console.log('isolated trusted-link script: passed');
