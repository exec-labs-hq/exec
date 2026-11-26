/**
 * Per-composition aliasing of managed `@font-face` families.
 * Two scenes may declare the same family name with different files, and CSS family names are global,
 * so each composition renames its managed families to a unique identifier. Supported references are
 * `font-family` and `font` declarations in stylesheets and inline styles. Anything else that could
 * name a managed family (custom properties, scripts, canvas fonts) is reported, never guessed.
 */
const MANAGED_SRC_RE = /__EXEC_ASSET_[A-Za-z0-9_-]+__|__EXEC_IMPORT_FONT_\d+__/;
const FACE_RE = /@font-face\s*\{([^{}]*)\}/gi;
const DECL_RE = /(^|[;{}\s])(font-family|font|--[\w-]+)(\s*:\s*)([^;{}]*)/gi;
const STYLE_ATTR_RE = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
const FONT_SIZE_RE = /(?:^|\s)(?:\d*\.?\d+(?:px|pt|pc|cm|mm|in|q|em|rem|ex|ch|%|vh|vw|vmin|vmax)|(?:xx?-)?(?:small|large)|xxx-large|medium|larger|smaller|(?:calc|var|clamp|min|max)\([^)]*\))(?:\s*\/\s*[^\s,]+)?\s+(?=\S)/i;
const SCRIPT_FONT_WRITE_RE = /font-?family|\.font\s*=|\.font\s*\+=|setProperty\s*\(\s*['"`]font|cssText|setAttribute\s*\(\s*['"`]style|\bFontFace\b|\bfonts\s*\.\s*(?:load|check|add)\b/i;

export function normalizeFontName(raw: string): string {
  return raw.replace(/&quot;|&#0*34;|&#0*39;|&apos;/gi, '"').trim().replace(/^["']+|["']+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function splitTopLevel(list: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i]!;
    if (quote) { if (ch === '\\') i += 1; else if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) { out.push(list.slice(start, i)); start = i + 1; }
  }
  out.push(list.slice(start));
  return out;
}

export interface ManagedFontFamilies { families: string[]; conflicts: string[] }

/** Families declared by `@font-face` blocks that point at managed assets; `conflicts` also have an unmanaged face. */
export function collectManagedFontFamilies(styles: readonly string[]): ManagedFontFamilies {
  const managed = new Map<string, string>(), unmanaged = new Set<string>();
  for (const css of styles) {
    for (const face of css.matchAll(FACE_RE)) {
      const body = face[1] ?? '';
      const family = /(?:^|[;\s])font-family\s*:\s*([^;]*)/i.exec(body)?.[1];
      if (!family) continue;
      const key = normalizeFontName(family);
      if (!key) continue;
      if (MANAGED_SRC_RE.test(body)) managed.set(key, key); else unmanaged.add(key);
    }
  }
  const families = [...managed.keys()];
  return { families, conflicts: families.filter((f) => unmanaged.has(f)) };
}

export function buildFontAliases(families: readonly string[], namespace: string): Map<string, string> {
  const ns = namespace.replace(/[^A-Za-z0-9_-]/g, '_');
  return new Map(families.map((f) => [f, `${ns}--${f.replace(/[^A-Za-z0-9_-]/g, '_')}`]));
}

function rewriteList(list: string, aliases: ReadonlyMap<string, string>): string {
  return splitTopLevel(list).map((item) => {
    const alias = aliases.get(normalizeFontName(item));
    return alias ? `${/^\s*/.exec(item)?.[0] ?? ''}${alias}${/\s*$/.exec(item)?.[0] ?? ''}` : item;
  }).join(',');
}

function mentions(value: string, aliases: ReadonlyMap<string, string>): boolean {
  const flat = value.replace(/&quot;|&#0*3[49];|&apos;|["']/gi, ' ').replace(/\s+/g, ' ').toLowerCase();
  return [...aliases.keys()].some((name) => flat.includes(name));
}

/** Rewrites font-family and font declarations in a stylesheet or inline style value. */
export function aliasFontFamiliesInCss(css: string, aliases: ReadonlyMap<string, string>): { css: string; unsupported: string[] } {
  const unsupported: string[] = [];
  if (aliases.size === 0) return { css, unsupported };
  const out = css.replace(DECL_RE, (full, lead: string, prop: string, colon: string, value: string) => {
    const p = prop.toLowerCase();
    if (p === 'font-family') return `${lead}${prop}${colon}${rewriteList(value, aliases)}`;
    if (p === 'font') {
      const size = FONT_SIZE_RE.exec(value);
      if (!size) { if (mentions(value, aliases)) unsupported.push('a font shorthand it cannot parse'); return full; }
      const at = size.index + size[0].length;
      return `${lead}${prop}${colon}${value.slice(0, at)}${rewriteList(value.slice(at), aliases)}`;
    }
    if (mentions(value, aliases)) unsupported.push(`a custom property (${prop})`);
    return full;
  });
  return { css: out, unsupported };
}

/** Rewrites inline `style="..."` attributes in fragment markup. */
export function aliasFontFamiliesInMarkup(html: string, aliases: ReadonlyMap<string, string>): string {
  if (aliases.size === 0) return html;
  return html.replace(STYLE_ATTR_RE, (_full, head: string, dq?: string, sq?: string) => {
    const rewritten = aliasFontFamiliesInCss(dq ?? sq ?? '', aliases).css;
    return dq !== undefined ? `${head}"${rewritten}"` : `${head}'${rewritten}'`;
  });
}

/** Reasons the composition's font setup cannot be aliased faithfully. Empty means supported. */
export function fontAliasProblems(params: { styles: readonly string[]; inlineStyles: readonly string[]; script: string }): string[] {
  const { families, conflicts } = collectManagedFontFamilies(params.styles);
  if (families.length === 0) return [];
  const aliases = buildFontAliases(families, 'x');
  const problems: string[] = [];
  for (const name of conflicts) problems.push(`family "${name}" mixes managed and unmanaged faces`);
  for (const css of [...params.styles, ...params.inlineStyles]) {
    for (const why of aliasFontFamiliesInCss(css, aliases).unsupported) problems.push(`family names used in ${why}`);
  }
  if (SCRIPT_FONT_WRITE_RE.test(params.script)) problems.push('scripts that set or load fonts');
  return [...new Set(problems)];
}

/** Rewrites @font-face definitions and references for a composition. Call before managed URLs are resolved. */
export function aliasManagedFonts(styles: readonly string[], namespace: string): { styles: string[]; aliases: Map<string, string> } {
  const { families, conflicts } = collectManagedFontFamilies(styles);
  const aliases = buildFontAliases(families.filter((f) => !conflicts.includes(f)), namespace);
  return { styles: styles.map((css) => aliasFontFamiliesInCss(css, aliases).css), aliases };
}
