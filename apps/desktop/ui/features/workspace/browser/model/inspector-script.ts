import type { GrabbedElementContext } from './types.js';

/**
 * Formats structured DOM element details into the exact prompt-friendly
 * browser context layout.
 */
export function formatGrabbedElementContext(ctx: GrabbedElementContext): string {
  const nearby = ctx.nearbyContext.length > 0
    ? ctx.nearbyContext.map((line) => `- ${line}`).join('\n')
    : '- (none)';

  const styles = Object.entries(ctx.computedStyles)
    .map(([key, val]) => `  ${key}: ${val}`)
    .join('\n');

  return [
    `Attached browser context from ${ctx.url}`,
    '',
    'Selected element:',
    ctx.tag,
    `Role: ${ctx.role}`,
    `Selector: ${ctx.selector}`,
    `Dimensions: ${ctx.dimensions}`,
    '',
    'Nearby context:',
    nearby,
    '',
    'Computed styles:',
    styles || '  (none)',
    '',
    'HTML:',
    ctx.html,
    '',
    `Ancestor path: ${ctx.ancestorPath}`,
    `Full DOM path: ${ctx.fullDomPath}`,
  ].join('\n');
}

/**
 * Generates the self-contained JavaScript snippet to be injected into the
 * native webview for element picking, hover badging, and clipboard copy.
 */
export function buildInspectorScript(): string {
  return `(() => {
  if (window.__exec_inspector_teardown) {
    window.__exec_inspector_teardown();
  }

  const highlight = document.createElement('div');
  highlight.id = '__exec_inspector_box';
  highlight.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #3b82f6;border-radius:4px;box-shadow:0 0 0 1px rgba(0,0,0,0.5);display:none;box-sizing:border-box;transition:all 40ms ease;';

  const badge = document.createElement('div');
  badge.id = '__exec_inspector_badge';
  badge.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:rgba(18,18,18,0.92);color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:11px;font-weight:500;padding:3px 7px;border-radius:4px;box-shadow:0 2px 8px rgba(0,0,0,0.5);display:none;white-space:nowrap;line-height:1.3;border:1px solid rgba(255,255,255,0.15);';

  document.body.appendChild(highlight);
  document.body.appendChild(badge);

  let currentTarget = null;

  function getSelector(el) {
    if (el.id) return '#' + el.id;
    let sel = el.tagName.toLowerCase();
    if (el.className && typeof el.className === 'string') {
      const classes = el.className.trim().split(/\\s+/).filter(c => c && !c.includes(':') && !c.includes('/') && !c.includes('['));
      if (classes.length > 0) sel += '.' + classes.slice(0, 3).join('.');
    }
    return sel;
  }

  function getAncestorPath(el) {
    const parts = [];
    let curr = el.parentElement;
    while (curr && curr !== document.body && curr !== document.documentElement && parts.length < 8) {
      parts.push(curr.tagName.toLowerCase());
      curr = curr.parentElement;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function getFullDomPath(el) {
    const parts = [];
    let curr = el;
    while (curr && curr !== document.documentElement && parts.length < 10) {
      let part = curr.tagName.toLowerCase();
      if (curr.id) part += '#' + curr.id;
      else if (curr.className && typeof curr.className === 'string') {
        const cls = curr.className.trim().split(/\\s+/).filter(Boolean)[0];
        if (cls) part += '.' + cls;
      }
      parts.unshift(part);
      curr = curr.parentElement;
    }
    return parts.join(' > ');
  }

  function getNearbyContext(el) {
    const results = [];
    if (el.parentElement) {
      for (const child of el.parentElement.children) {
        if (child === el) continue;
        const text = (child.innerText || child.textContent || '').trim().replace(/\\s+/g, ' ');
        if (text && text.length > 0 && text.length < 200) {
          results.push(text.slice(0, 120));
          if (results.length >= 3) break;
        }
      }
    }
    return results;
  }

  function onMouseMove(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === highlight || el === badge || el === document.body || el === document.documentElement) {
      highlight.style.display = 'none';
      badge.style.display = 'none';
      currentTarget = null;
      return;
    }
    currentTarget = el;
    const rect = el.getBoundingClientRect();
    highlight.style.display = 'block';
    highlight.style.top = rect.top + 'px';
    highlight.style.left = rect.left + 'px';
    highlight.style.width = rect.width + 'px';
    highlight.style.height = rect.height + 'px';

    const textContent = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
    const preview = textContent ? '"' + textContent.slice(0, 32) + (textContent.length > 32 ? '...' : '') + '" ' : '';
    badge.textContent = el.tagName.toLowerCase() + ' ' + preview + Math.round(rect.width) + 'x' + Math.round(rect.height);
    badge.style.display = 'block';

    const badgeTop = (rect.bottom + 26 > window.innerHeight)
      ? Math.max(4, rect.top - 24)
      : rect.bottom + 4;
    badge.style.top = badgeTop + 'px';
    badge.style.left = Math.max(4, Math.min(window.innerWidth - 200, rect.left)) + 'px';
  }

  function onClick(e) {
    if (!currentTarget) return;
    e.preventDefault();
    e.stopPropagation();

    const el = currentTarget;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const role = el.getAttribute('role') || el.tagName.toLowerCase();
    const selector = getSelector(el);
    const ancestorPath = getAncestorPath(el);
    const fullDomPath = getFullDomPath(el);
    const nearby = getNearbyContext(el);

    const outerHtml = el.outerHTML;
    const htmlSnippet = outerHtml.length > 600
      ? outerHtml.slice(0, 600) + '... (truncated)'
      : outerHtml;

    const payload = [
      'Attached browser context from ' + window.location.href,
      '',
      'Selected element:',
      el.tagName.toLowerCase(),
      'Role: ' + role,
      'Selector: ' + selector,
      'Dimensions: ' + Math.round(rect.width) + 'x' + Math.round(rect.height),
      '',
      'Nearby context:',
      nearby.length > 0 ? nearby.map(n => '- ' + n).join('\\n') : '- (none)',
      '',
      'Computed styles:',
      '  display: ' + style.display,
      '  font-size: ' + style.fontSize,
      '  color: ' + style.color,
      '',
      'HTML:',
      htmlSnippet,
      '',
      'Ancestor path: ' + ancestorPath,
      'Full DOM path: ' + fullDomPath,
    ].join('\\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(payload).catch(() => {});
    }

    badge.textContent = 'Copied!';
    badge.style.background = 'rgba(16, 185, 129, 0.95)';
    highlight.style.borderColor = '#10b981';

    setTimeout(() => {
      teardown();
    }, 900);
  }

  function teardown() {
    window.removeEventListener('mousemove', onMouseMove, true);
    window.removeEventListener('click', onClick, true);
    highlight.remove();
    badge.remove();
    delete window.__exec_inspector_teardown;
  }

  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('click', onClick, true);
  window.__exec_inspector_teardown = teardown;
})();`;
}
