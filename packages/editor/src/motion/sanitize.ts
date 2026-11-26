import {
  decodeCssEscapes,
  extractAttrUrls,
  extractCssUrls,
  normalizeUrlForSchemeCheck,
  scanMotionHtml,
  stripJsCommentsAndStrings,
} from './html-scan.js';
import {
  lineAtOffset,
  MAX_MOTION_DOM_DEPTH,
  MAX_MOTION_HTML_BYTES,
  utf8ByteLength,
  type MotionFinding,
  type SanitizeResult,
} from './types.js';

const FORBIDDEN_ELEMENTS = new Set([
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'base', 'form', 'portal', 'meta', 'link', 'noscript', 'foreignobject', 'math',
]);

const URL_ATTRS = new Set([
  'href', 'xlink:href', 'src', 'srcset', 'imagesrcset', 'action', 'formaction',
  'data', 'poster', 'cite', 'background', 'to', 'from', 'values',
]);

const SAFE_DATA_IMAGE_RE = /^data:(?:image\/(?:png|jpeg|jpg|gif|webp|avif)|font\/(?:ttf|otf|woff|woff2))(?:;|,)/i;
const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|livescript|mocha):/i;
const EXTERNAL_URL_RE = /^(?:https?:|wss?:|ftp:|file:|\/\/)/i;

function errFinding(code: string, line: number, message: string, fix: string): MotionFinding {
  return { level: 'error', code, line, message, fix };
}

function classifyUrl(raw: string): 'ok' | 'dangerous' | 'external' {
  const norm = normalizeUrlForSchemeCheck(raw);
  if (!norm || norm.startsWith('#')) return 'ok';
  if (DANGEROUS_SCHEME_RE.test(norm)) return 'dangerous';
  if (/^data:/i.test(norm)) return SAFE_DATA_IMAGE_RE.test(norm) ? 'ok' : 'dangerous';
  if (EXTERNAL_URL_RE.test(norm)) return 'external';
  return 'ok';
}

function checkCssSnippet(css: string, baseLine: number, findings: MotionFinding[]): void {
  const clean = decodeCssEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  const importHit = /@import\b/i.exec(clean);
  if (importHit) {
    findings.push(
      errFinding(
        'exec_no_network',
        baseLine + lineAtOffset(clean, importHit.index) - 1,
        'CSS @import is not allowed in motion fragments.',
        'Remove @import and use --brand-font or declared font parameters.',
      ),
    );
  }
  if (/\bexpression\s*\(|-moz-binding\s*:|behavior\s*:/i.test(clean)) {
    findings.push(
      errFinding(
        'exec_dangerous_url',
        baseLine,
        'Executable CSS expressions or bindings are not allowed.',
        'Use standard CSS properties and GSAP timeline tweens.',
      ),
    );
  }
  for (const rawUrl of extractCssUrls(css)) {
    const verdict = classifyUrl(rawUrl);
    if (verdict === 'external') {
      findings.push(
        errFinding(
          'exec_no_network',
          baseLine,
          `External CSS url("${rawUrl.slice(0, 60)}") is not allowed.`,
          'Pass images or fonts through declared motion parameters instead of remote URLs.',
        ),
      );
    } else if (verdict === 'dangerous') {
      findings.push(
        errFinding(
          'exec_dangerous_url',
          baseLine,
          `Unsafe CSS url("${rawUrl.slice(0, 60)}") is not allowed.`,
          'Use a local #id reference or a declared image parameter.',
        ),
      );
    }
  }
}

const SCRIPT_NETWORK_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly label: string }> = [
  { re: /(?<![.\w$])fetch\s*\(|\.\s*fetch\s*\(/, label: 'fetch()' },
  { re: /\bXMLHttpRequest\b/, label: 'XMLHttpRequest' },
  { re: /\bWebSocket\b/, label: 'WebSocket' },
  { re: /\bEventSource\b/, label: 'EventSource' },
  { re: /\b(?:webkit)?RTCPeerConnection\b|\bRTCDataChannel\b/, label: 'WebRTC' },
  { re: /\bSharedWorker\b/, label: 'SharedWorker' },
  { re: /\bWorker\b/, label: 'Worker' },
  { re: /\bsendBeacon\b/, label: 'navigator.sendBeacon' },
  { re: /\bserviceWorker\b/, label: 'navigator.serviceWorker' },
  { re: /\bBroadcastChannel\b/, label: 'BroadcastChannel' },
];
const SCRIPT_ESCAPE_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly label: string }> = [
  { re: /(?:window|self|globalThis)\s*\.\s*(?:parent|top|opener|frames)\b/, label: 'window.parent/top/opener' },
  { re: /(?<![.\w$])(?:parent|top|opener)\s*(?:\.|\[)/, label: 'parent/top/opener frame access' },
  { re: /(?<![.\w$])(?:localStorage|sessionStorage|indexedDB)\b(?!\s*:)/, label: 'browser storage API' },
  { re: /(?:window|self|globalThis)\s*\.\s*(?:localStorage|sessionStorage|indexedDB)\b/, label: 'browser storage API' },
  { re: /\bdocument\s*\.\s*(?:cookie|domain|write|writeln)\b/, label: 'document.cookie/write' },
  { re: /(?<![.\w$])eval\s*\(/, label: 'eval()' },
  { re: /\bnew\s+Function\b|(?<![.\w$])Function\s*\(|\bconstructor\b/, label: 'Function() or constructor' },
];

const BRACKET_ESCAPE_RE =
  /(?:\[\s*(['"`])constructor\1\s*\])|(?:(?:window|self|globalThis|document)\s*\[\s*(['"`])(?:parent|top|opener|frames|localStorage|sessionStorage|indexedDB|cookie|domain|write|writeln|eval|Function|constructor|fetch|XMLHttpRequest|WebSocket|EventSource|Worker|SharedWorker)\2\s*\])/;

function checkScriptBlock(code: string, baseLine: number, findings: MotionFinding[]): void {
  const bracketHit = BRACKET_ESCAPE_RE.exec(code);
  if (bracketHit) {
    findings.push(
      errFinding(
        'exec_sandbox_escape',
        baseLine + lineAtOffset(code, bracketHit.index) - 1,
        'Bracket-indexed access to restricted browser globals is not allowed.',
        'Use only ExecKit and gsap.timeline({ paused: true }) in motion scripts.',
      ),
    );
  }
  const { stripped } = stripJsCommentsAndStrings(code);
  const importHit = /(?<![.\w$])import\s*\(|(?:^|[;\n])\s*import\s+[\w*{'"`]/m.exec(stripped);
  if (importHit) {
    findings.push(
      errFinding(
        'exec_external_script',
        baseLine + lineAtOffset(stripped, importHit.index) - 1,
        'ES module import statements and dynamic import() are not allowed in motion fragments.',
        'Use the global gsap and ExecKit helpers directly inside the inline <script>.',
      ),
    );
  }
  for (const item of SCRIPT_NETWORK_PATTERNS) {
    const hit = item.re.exec(stripped);
    if (hit) {
      findings.push(
        errFinding(
          'exec_no_network',
          baseLine + lineAtOffset(stripped, hit.index) - 1,
          `Network or worker API "${item.label}" is not allowed in motion fragments.`,
          'Remove all network and worker calls; pass external data via ExecKit.param().',
        ),
      );
    }
  }
  for (const item of SCRIPT_ESCAPE_PATTERNS) {
    const hit = item.re.exec(stripped);
    if (hit) {
      findings.push(
        errFinding(
          'exec_sandbox_escape',
          baseLine + lineAtOffset(stripped, hit.index) - 1,
          `Disallowed sandbox or dynamic-code API "${item.label}" in motion script.`,
          'Only mutate elements inside this composition and drive state via gsap.timeline({ paused: true }).',
        ),
      );
    }
  }
}

export function sanitizeMotionHtml(html: string): SanitizeResult {
  const findings: MotionFinding[] = [];
  const bytes = utf8ByteLength(html);
  if (bytes > MAX_MOTION_HTML_BYTES) {
    findings.push(
      errFinding(
        'exec_size',
        1,
        `Motion fragment is ${bytes} bytes, exceeding the ${MAX_MOTION_HTML_BYTES}-byte (128 KiB) limit.`,
        'Simplify markup, inline SVG paths, or styles so the fragment stays under 128 KiB.',
      ),
    );
    return { ok: false, html: '', problems: findings, findings };
  }

  const scanned = scanMotionHtml(html);
  if (scanned.unclosedCommentLine !== null) {
    findings.push(
      errFinding(
        'exec_malformed_html',
        scanned.unclosedCommentLine,
        'Unclosed HTML comment in motion fragment.',
        'Close every <!-- comment with -->.',
      ),
    );
  }
  if (scanned.maxDepth > MAX_MOTION_DOM_DEPTH) {
    findings.push(
      errFinding(
        'exec_dom_depth',
        scanned.maxDepthLine,
        `DOM nesting depth ${scanned.maxDepth} exceeds the maximum depth of ${MAX_MOTION_DOM_DEPTH}.`,
        `Flatten nested wrapper elements to at most ${MAX_MOTION_DOM_DEPTH} levels.`,
      ),
    );
  }

  for (const tag of scanned.tags) {
    if (FORBIDDEN_ELEMENTS.has(tag.name)) {
      findings.push(
        errFinding(
          'exec_forbidden_element',
          tag.line,
          `Disallowed element <${tag.name}> in motion fragment.`,
          `Remove <${tag.name}> and render visuals using plain HTML, CSS, or inline SVG.`,
        ),
      );
      continue;
    }
    if (tag.name === 'script' && tag.inSvg) {
      findings.push(
        errFinding(
          'exec_forbidden_element',
          tag.line,
          'Inline <script> inside <svg> is not allowed.',
          'Move animation logic to the single top-level fragment <script> using gsap.timeline({ paused: true }).',
        ),
      );
    }
    if (tag.name === 'script') {
      const srcAttr = tag.attrs.find((a) => a.name === 'src');
      const typeAttr = tag.attrs.find((a) => a.name === 'type');
      if (srcAttr) {
        findings.push(errFinding('exec_external_script', srcAttr.line, 'External <script src="..."> tags are not allowed in motion fragments.', 'Write animation code inline using the preloaded gsap and ExecKit globals.'));
      }
      if (typeAttr && typeAttr.value.trim().toLowerCase() === 'module') {
        findings.push(errFinding('exec_external_script', typeAttr.line, '<script type="module"> is not allowed in motion fragments.', 'Remove type="module" and write a plain inline script.'));
      }
    }

    if (tag.name === 'set' || tag.name === 'animate' || tag.name === 'animatetransform') {
      const attrName = tag.attrs.find((a) => a.name === 'attributename')?.value.trim().toLowerCase() ?? '';
      if (attrName.startsWith('on')) {
        findings.push(errFinding('exec_inline_handler', tag.line, `SVG animation targeting event attribute "${attrName}" is not allowed.`, 'Animate presentation properties through the GSAP timeline instead.'));
      }
    }

    for (const attr of tag.attrs) {
      if (attr.name.startsWith('on') || attr.name === 'srcdoc') {
        findings.push(errFinding('exec_inline_handler', attr.line, `Disallowed executable attribute "${attr.rawName}" in motion fragment.`, 'Remove inline event or srcdoc attributes; motion fragments are pure functions of timeline time.'));
      } else if (attr.name === 'style') {
        checkCssSnippet(attr.value, attr.line, findings);
      } else if (tag.name === 'use' && (attr.name === 'href' || attr.name === 'xlink:href')) {
        const norm = normalizeUrlForSchemeCheck(attr.value);
        if (norm && !norm.startsWith('#')) {
          findings.push(errFinding('exec_no_network', attr.line, `<use ${attr.rawName}="..."> may only reference a local #id within the same fragment.`, 'Inline the referenced SVG <defs> symbol and point href to "#symbolId".'));
        }
      } else if (URL_ATTRS.has(attr.name) && tag.name !== 'script') {
        for (const candidate of extractAttrUrls(attr.name, attr.value)) {
          const verdict = classifyUrl(candidate);
          if (verdict === 'dangerous') {
            findings.push(errFinding('exec_dangerous_url', attr.line, `Unsafe URL scheme in ${attr.rawName} attribute is not allowed.`, 'Remove executable or HTML data: URLs.'));
          } else if (verdict === 'external') {
            findings.push(errFinding('exec_no_network', attr.line, `External network URL in ${attr.rawName}="${candidate.slice(0, 60)}" is not allowed.`, 'Declare an image parameter via ExecKit.param() instead of hard-coding remote URLs.'));
          }
        }
      }
    }
  }

  for (const styleBlock of scanned.styles) checkCssSnippet(styleBlock.content, styleBlock.line, findings);
  for (const scriptBlock of scanned.scripts) {
    checkScriptBlock(scriptBlock.content, scriptBlock.line, findings);
  }

  const ok = !findings.some((f) => f.level === 'error');
  return { ok, html: ok ? html : '', problems: findings, findings };
}
