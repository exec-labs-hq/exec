import { stripCssComments } from '../motion/import-hyperframes-helpers.js';
import { escapeCssAttributeValue, escapeCssIdentifier, replaceSelectorIdTokens } from './selector-id-tokens.js';

export const URL_HASH_REF_RE = /(url\(\s*)(["']?)#([^"')\s]+)\2(\s*\))/gi;
const COMP_ATTR_SELECTOR_RE = /\[data-composition-id(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\]]*))?\]/gi;

function splitTopLevelCommas(selectorList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(selectorList.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selectorList.slice(start));
  return parts;
}

function scopeSingleSelector(selector: string, scope: string, idMap: ReadonlyMap<string, string>): string {
  const innerRootId = idMap.get('root');
  const compAttrTarget = innerRootId ? `#${escapeCssIdentifier(innerRootId)}` : scope;
  const withCompAttr = selector.replace(COMP_ATTR_SELECTOR_RE, compAttrTarget);
  const withIds =
    idMap.size > 0
      ? replaceSelectorIdTokens(withCompAttr, [...idMap.keys()], (id) => `#${escapeCssIdentifier(idMap.get(id) ?? id)}`)
      : withCompAttr;
  const trimmed = withIds.trim();
  if (!trimmed) return withIds;
  const leading = /^\s*/.exec(withIds)?.[0] ?? '';
  const trailing = /\s*$/.exec(withIds)?.[0] ?? '';
  if (trimmed === '*') return `${leading}${scope}, ${scope} *${trailing}`;

  if (!innerRootId) {
    if (/^(html|body|:root|#root)$/i.test(trimmed)) return `${leading}${scope}${trailing}`;
    const withRootHost = replaceSelectorIdTokens(withIds, ['root'], () => scope);
    if (withRootHost !== withIds) return withRootHost;
  } else if (/^(html|body|:root)$/i.test(trimmed)) {
    return `${leading}${scope}${trailing}`;
  }

  if (
    trimmed === scope ||
    trimmed.startsWith(`${scope} `) ||
    trimmed.startsWith(`${scope}>`) ||
    trimmed.startsWith(`${scope}+`) ||
    trimmed.startsWith(`${scope}~`) ||
    trimmed.startsWith(`${scope}:`) ||
    trimmed.startsWith(`${scope}.`) ||
    trimmed.startsWith(`${scope}[`)
  ) {
    return `${leading}${trimmed}${trailing}`;
  }
  return `${leading}${scope} ${trimmed}${trailing}`;
}

function findMatchingBrace(css: string, openBraceIndex: number): number {
  let depth = 0;
  let quote = '';
  for (let i = openBraceIndex; i < css.length; i += 1) {
    const ch = css[i]!;
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const KEYFRAMES_RE = /@(-webkit-)?keyframes\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z_][\w-]*))/gi;
const ANIMATION_DECL_RE = /((?:^|[;{\s])(?:-webkit-)?animation(?:-name)?\s*:)([^;}]*)/gi;

function collectKeyframeNames(css: string, compositionId: string): Map<string, string> {
  const ns = compositionId.replace(/[^A-Za-z0-9_-]/g, '_');
  const names = new Map<string, string>();
  for (const m of css.matchAll(KEYFRAMES_RE)) {
    const name = m[2] ?? m[3] ?? m[4];
    if (name && !names.has(name)) names.set(name, `${ns}--${name}`);
  }
  return names;
}

function renameAnimationRefs(body: string, names: ReadonlyMap<string, string>): string {
  if (names.size === 0) return body;
  return body.replace(ANIMATION_DECL_RE, (_full, head: string, value: string) =>
    `${head}${value.replace(/"([^"]+)"|'([^']+)'|(-?[A-Za-z_][\w-]*)/g, (tok: string, dq?: string, sq?: string, id?: string) => {
      const mapped = names.get(dq ?? sq ?? id ?? '');
      return mapped ? (id ? mapped : `"${mapped}"`) : tok;
    })}`);
}

export function scopeCssToComposition(
  css: string,
  compositionId: string,
  idMap: ReadonlyMap<string, string> = new Map(),
  resolveFontAssetUrl?: (hash: string) => string,
): string {
  const trimmedId = compositionId.trim();
  if (!css.trim() || !trimmedId) return css;
  const scope = `[data-composition-id="${escapeCssAttributeValue(trimmedId)}"]`;
  const cleanCss = stripCssComments(css);
  let withRefs =
    idMap.size > 0
      ? cleanCss.replace(URL_HASH_REF_RE, (full, pre: string, q: string, id: string, post: string) => {
          const mapped = idMap.get(id);
          return mapped ? `${pre}${q}#${mapped}${q}${post}` : full;
        })
      : cleanCss;
  if (resolveFontAssetUrl) {
    withRefs = withRefs.replace(
      /\burl\(\s*(["']?)assets\/([0-9a-f]{40})\.woff2\1\s*\)/gi,
      (_full, q: string, hash: string) => {
        const quote = q || '"';
        return `url(${quote}${resolveFontAssetUrl(hash.toLowerCase())}${quote})`;
      },
    );
  }

  return scopeBlocks(withRefs, compositionId, scope, idMap, collectKeyframeNames(withRefs, trimmedId));
}

function scopeBlocks(
  withRefs: string,
  compositionId: string,
  scope: string,
  idMap: ReadonlyMap<string, string>,
  keyframeNames: ReadonlyMap<string, string>,
): string {
  let out = '';
  let cursor = 0;
  while (cursor < withRefs.length) {
    let openBrace = -1;
    let quote = '';
    for (let i = cursor; i < withRefs.length; i += 1) {
      const ch = withRefs[i]!;
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '{') {
        openBrace = i;
        break;
      }
    }
    if (openBrace === -1) {
      out += withRefs.slice(cursor);
      break;
    }
    const closeBrace = findMatchingBrace(withRefs, openBrace);
    if (closeBrace === -1) {
      out += withRefs.slice(cursor);
      break;
    }
    const rawHeader = withRefs.slice(cursor, openBrace);
    const body = withRefs.slice(openBrace + 1, closeBrace);
    const headerTrim = rawHeader.trim();

    if (headerTrim.startsWith('@')) {
      if (/^@(?:media|supports|container|document)\b/i.test(headerTrim)) {
        out += `${rawHeader}{${scopeBlocks(body, compositionId, scope, idMap, keyframeNames)}}`;
      } else if (/^@(?:-webkit-)?keyframes\b/i.test(headerTrim)) {
        const renamed = headerTrim.replace(KEYFRAMES_RE, (full, _p: string | undefined, dq?: string, sq?: string, id?: string) => {
          const mapped = keyframeNames.get(dq ?? sq ?? id ?? '');
          return mapped ? `@${_p ?? ''}keyframes ${mapped}` : full;
        });
        out += `${renamed}{${body}}`;
      } else {
        out += `${rawHeader}{${body}}`;
      }
    } else {
      const parts = splitTopLevelCommas(rawHeader);
      if (!headerTrim || parts.every((s) => /^(?:from|to|\d+(?:\.\d+)?%)$/i.test(s.trim()))) {
        out += `${rawHeader}{${body}}`;
      } else {
        const scoped = parts.map((s) => scopeSingleSelector(s, scope, idMap)).join(',');
        out += `${scoped}{${renameAnimationRefs(body, keyframeNames)}}`;
      }
    }
    cursor = closeBrace + 1;
  }
  return out;
}
