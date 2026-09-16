/** Sanitise renderer-produced SVG before it enters the document. */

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
const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src', 'from', 'to', 'values']);
const SAFE_URL = /^(?:#|\/|\.{1,2}\/|https?:|mailto:)/i;

function scrubElement(element: Element): void {
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase();
    if (name.startsWith('on')) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (URL_ATTRIBUTES.has(name) && !SAFE_URL.test(attribute.value.trim())) {
      element.removeAttribute(attribute.name);
    }
  }
}

/** Return safe SVG or null when the input is not parseable SVG. */
export function sanitizeSvg(svg: string): string | null {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.nodeName === 'parsererror' || root.nodeName.toLowerCase() !== 'svg') {
    return null;
  }
  if (parsed.getElementsByTagName('parsererror').length > 0) return null;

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

  root.removeAttribute('width');
  root.setAttribute('height', 'auto');
  root.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  return new XMLSerializer().serializeToString(root);
}
