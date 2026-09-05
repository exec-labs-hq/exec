/**
 * Sanitise SVG produced by a diagram renderer before it reaches the document.
 *
 * A plan is written by people and by agents, and an agent will happily emit a
 * diagram containing whatever a page it read told it to emit. The renderer runs
 * with its own strict mode on, but that is the renderer's promise about its own
 * behaviour, not ours about the output. This is the boundary where the promise
 * is checked, because it is the last point before the markup is inserted.
 *
 * The policy is an allowlist of shapes, not a blocklist of attacks: anything
 * that can execute, navigate, or embed is removed outright.
 */

/** Elements that can run code, embed a document, or navigate. */
const FORBIDDEN_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'link',
  'base',
  'meta',
  'animate',
  'set',
  'handler',
]);

/** Attributes carrying a URL, which must be inspected rather than trusted. */
const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src', 'from', 'to', 'values']);

/** Only these URL schemes may appear in a rendered diagram. */
const SAFE_URL = /^(?:#|\/|\.{1,2}\/|https?:|mailto:)/i;

function scrubElement(element: Element): void {
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase();
    // Every inline event handler, in one rule, so a new one cannot be missed.
    if (name.startsWith('on')) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (URL_ATTRIBUTES.has(name) && !SAFE_URL.test(attribute.value.trim())) {
      element.removeAttribute(attribute.name);
    }
  }
}

/**
 * Return `svg` with anything executable removed, or null when the input is not
 * parseable SVG at all. A null result is a render failure, not a blank block.
 */
export function sanitizeSvg(svg: string): string | null {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.nodeName === 'parsererror' || root.nodeName.toLowerCase() !== 'svg') {
    return null;
  }
  if (parsed.getElementsByTagName('parsererror').length > 0) return null;

  // Collect before mutating: removing during a live NodeList walk skips nodes.
  const doomed: Element[] = [];
  const walk = (element: Element): void => {
    if (FORBIDDEN_ELEMENTS.has(element.nodeName.toLowerCase())) {
      doomed.push(element);
      return;
    }
    scrubElement(element);
    for (const child of [...element.children]) walk(child);
  };
  walk(root);
  for (const element of doomed) element.remove();

  // The renderer sizes the diagram; the block frame owns how wide it may be.
  root.removeAttribute('width');
  root.setAttribute('height', 'auto');
  root.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  return new XMLSerializer().serializeToString(root);
}
