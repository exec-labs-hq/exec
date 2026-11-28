(function () {
  var win = globalThis.window || globalThis, doc = globalThis.document;
  if (!doc) return;
  var FORBIDDEN = new Set(['constructor', '__proto__', 'prototype']), BLOCKED_WIN = new Set(['location', 'parent', 'top', 'opener', 'localStorage', 'sessionStorage', 'fetch', 'eval', 'Function']), REGEX_KW = new Set(['return', 'throw', 'case', 'typeof', 'void', 'in', 'of', 'else', 'new', 'delete']);
  var BLOCKED_TAGS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base', 'form', 'portal', 'math', 'foreignobject']);
  var SAFE_SVG_PATH_ATTRS = new Set(['d', 'fill', 'stroke', 'stroke-opacity', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'class']);
  var SAFE_CTORS = new Set([Map, Set, RegExp, Array, Object, Error, TypeError, RangeError, Number, String, Boolean]), RETURN = 1, BREAK = 2, CONTINUE = 3;
  function isBlockedNode(x) {
    if (!x || typeof x !== 'object') return false;
    var tn = typeof x.tagName === 'string' ? x.tagName.toLowerCase().split(':').pop() : '';
    return Boolean(tn && BLOCKED_TAGS.has(tn));
  }
  function checkSafeAttr(name, val) {
    var k = String(name || '').trim().toLowerCase();
    if (!k || /^on/i.test(k) || k === 'srcdoc' || k === 'formaction') throw new TypeError('Attribute not allowed');
    if ((k === 'href' || k === 'xlink:href' || k === 'src' || k === 'action') && /^\s*(?:javascript|vbscript|data\s*:\s*(?!image\/))/i.test(String(val == null ? '' : val))) {
      throw new TypeError('URL not allowed');
    }
  }
  function applySafeSvgPaths(svgEl, markup) {
    if (typeof markup !== 'string') return false;
    var rest = markup.trim();
    var nodes = [];
    var tagRe = /^<path\b([^>]*?)\/>/i;
    var attrRe = /^\s*([a-z][a-z0-9-]*)\s*=\s*"([^"<>]*)"/i;
    while (rest.length > 0) {
      var tm = tagRe.exec(rest);
      if (!tm) return false;
      var rawAttrs = tm[1], pairs = [];
      while (rawAttrs.trim().length > 0) {
        var am = attrRe.exec(rawAttrs);
        if (!am || !SAFE_SVG_PATH_ATTRS.has(am[1].toLowerCase())) return false;
        pairs.push([am[1], am[2]]);
        rawAttrs = rawAttrs.slice(am[0].length);
      }
      nodes.push(pairs);
      rest = rest.slice(tm[0].length).trim();
    }
    while (svgEl.firstChild) svgEl.removeChild(svgEl.firstChild);
    for (var i = 0; i < nodes.length; i++) {
      var p = doc.createElementNS(svgEl.namespaceURI || 'http://www.w3.org/2000/svg', 'path');
      for (var j = 0; j < nodes[i].length; j++) p.setAttribute(nodes[i][j][0], nodes[i][j][1]);
      svgEl.appendChild(p);
    }
    return true;
  }
  // The stock eight-node graph needs about 37,000 steps to prepare its sampled Bézier links.
  var MAX_MOTION_STEPS = 40000;
  function unesc(src, i) {
    var nx = src[i + 1];
    if (nx === 'x' && /^[0-9a-fA-F]{2}/.test(src.slice(i + 2, i + 4))) return [String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16)), i + 4];
    if (nx === 'u' && src[i + 2] === '{') { var cl = src.indexOf('}', i + 3); if (cl > i + 3) return [String.fromCodePoint(parseInt(src.slice(i + 3, cl), 16)), cl + 1]; }
    if (nx === 'u' && /^[0-9a-fA-F]{4}/.test(src.slice(i + 2, i + 6))) return [String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16)), i + 6];
    var map = { n: '\n', r: '\r', t: '\t', '0': '\0', b: '\b', f: '\f', v: '\v' };
    return [Object.prototype.hasOwnProperty.call(map, nx) ? map[nx] : nx, i + 2];
  }
  function tokenize(src) {
    var out = [], i = 0, n = src.length, multi = ['...', '===', '!==', '==', '!=', '<=', '>=', '=>', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '**'];
    while (i < n) {
      var ch = src[i];
      if (/\s/.test(ch)) { i += 1; continue; }
      if (ch === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i += 1; continue; }
      if (ch === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1; i += 2; continue; }
      if (ch === '/' && src[i + 1] !== '/' && src[i + 1] !== '*') {
        var prev = out[out.length - 1];
        if (!prev || (prev.k === 'p' && prev.v !== ')' && prev.v !== ']' && prev.v !== '++' && prev.v !== '--') || (prev.k === 'i' && REGEX_KW.has(prev.v))) {
          var pat = '', inCls = false; i += 1;
          while (i < n) { var rc = src[i]; if (rc === '\\' && i + 1 < n) { pat += rc + src[i + 1]; i += 2; continue; } if (rc === '[') inCls = true; else if (rc === ']') inCls = false; else if (rc === '/' && !inCls) { i += 1; break; } pat += rc; i += 1; }
          var fl = /^[dgimsuvy]*/.exec(src.slice(i))[0]; i += fl.length; out.push({ k: 'r', p: pat, f: fl }); continue;
        }
      }
      if (ch === "'" || ch === '"') {
        var q = ch, s = ''; i += 1;
        while (i < n && src[i] !== q) { if (src[i] === '\\' && i + 1 < n) { var u = unesc(src, i); s += u[0]; i = u[1]; } else s += src[i++]; }
        i += 1; out.push({ k: 's', v: s }); continue;
      }
      if (ch === '`') {
        var strs = [], exprs = [], seg = ''; i += 1;
        while (i < n && src[i] !== '`') {
          if (src[i] === '\\' && i + 1 < n) { var tu = unesc(src, i); seg += tu[0]; i = tu[1]; continue; }
          if (src[i] === '$' && src[i + 1] === '{') {
            strs.push(seg); seg = ''; i += 2; var d = 1, ex = '', sq = '';
            while (i < n && d > 0) {
              var ec = src[i];
              if (sq) { if (ec === '\\' && i + 1 < n) { ex += ec + src[i + 1]; i += 2; continue; } if (ec === sq) sq = ''; ex += src[i++]; continue; }
              if (ec === "'" || ec === '"' || ec === '`') sq = ec; else if (ec === '{') d += 1; else if (ec === '}') { d -= 1; if (d === 0) { i += 1; break; } }
              ex += src[i++];
            }
            exprs.push(ex); continue;
          }
          seg += src[i++];
        }
        strs.push(seg); i += 1; out.push({ k: 'tpl', s: strs, e: exprs }); continue;
      }
      var num = /^(?:\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+)/i.exec(src.slice(i)); if (num) { out.push({ k: 'n', v: Number(num[0]) }); i += num[0].length; continue; }
      var id = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i)); if (id) { out.push({ k: 'i', v: id[0] }); i += id[0].length; continue; }
      var op = multi.find(function (m) { return src.startsWith(m, i) && !(m === '?.' && /\d/.test(src[i + 2] || '')); }); out.push({ k: 'p', v: op || ch }); i += op ? op.length : 1;
    }
    out.push({ k: 'eof', v: '' }); return out;
  }
  function parseMotion(src) {
    var toks = tokenize(src), pos = 0, prec = { '||': 1, '??': 1, '&&': 2, '==': 3, '!=': 3, '===': 3, '!==': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, 'in': 4, 'instanceof': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '**': 7 };
    function pk(off) { return toks[pos + (off || 0)] || { k: 'eof', v: '' }; }
    function eat(v) { if (!v || pk().v === v) return toks[pos++]; throw new Error('Syntax'); }
    function match(v) { if (pk().v === v) { pos += 1; return true; } return false; }
    function parsePat() {
      if (match('[')) {
        var items = [];
        while (!match(']') && pk().k !== 'eof') { if (match(',')) items.push({ k: 'skip' }); else if (match('...')) { items.push({ k: 'rest', p: parsePat() }); match(','); } else { var sp = parsePat(), sd = match('=') ? parseAssign() : null; items.push({ k: 'el', p: sp, d: sd }); match(','); } }
        return { k: 'arr', a: items };
      }
      if (match('{')) {
        var props = [];
        while (!match('}') && pk().k !== 'eof') { if (match('...')) { props.push({ k: 'rest', n: String(eat().v) }); match(','); } else { var key = String(eat().v), tp = match(':') ? parsePat() : { k: 'id', n: key }, pd = match('=') ? parseAssign() : null; props.push({ k: 'prop', key: key, p: tp, d: pd }); match(','); } }
        return { k: 'obj', p: props };
      }
      if (pk().k !== 'i') throw new Error('Pattern');
      return { k: 'id', n: eat().v };
    }
    function parseParams() { eat('('); var ps = []; while (pk().v !== ')' && pk().k !== 'eof') { var rest = match('...'); ps.push([parsePat(), !rest && match('=') ? parseAssign() : null, rest]); match(','); } eat(')'); return ps; }
    function parseArgs() { var a = []; while (!match(')') && pk().k !== 'eof') { var sp = match('...'); a.push({ sp: sp, e: parseAssign() }); match(','); } return a; }
    function parsePrimary() {
      var t = pk();
      if (t.k === 'n' || t.k === 's') { pos += 1; return { t: 'lit', v: t.v }; }
      if (t.k === 'r') { pos += 1; return { t: 'rx', p: t.p, f: t.f }; }
      if (t.k === 'tpl') { pos += 1; return { t: 'tpl', s: t.s, e: t.e.map(function (x) { return parseMotionExpr(x); }) }; }
      if (t.k === 'i') {
        if (t.v === 'true' || t.v === 'false' || t.v === 'null' || t.v === 'undefined') { pos += 1; return { t: 'lit', v: t.v === 'true' ? true : t.v === 'false' ? false : t.v === 'null' ? null : undefined }; }
        if (t.v === 'function') { pos += 1; if (pk().k === 'i') pos += 1; return { t: 'fn', p: parseParams(), b: parseBlock() }; }
        if (pk(1).v === '=>') { pos += 2; return { t: 'fn', p: [[{ k: 'id', n: t.v }, null, false]], b: pk().v === '{' ? parseBlock() : { t: 'ret', a: parseAssign() } }; }
        pos += 1; return { t: 'id', n: t.v };
      }
      if (t.v === '(') {
        var save = pos; try { var ap = parseParams(); if (match('=>')) return { t: 'fn', p: ap, b: pk().v === '{' ? parseBlock() : { t: 'ret', a: parseAssign() } }; pos = save; } catch { pos = save; }
        eat('('); var e = parseAssign(); eat(')'); return e;
      }
      if (match('[')) { var items = []; while (!match(']') && pk().k !== 'eof') { var sp = match('...'); items.push({ sp: sp, e: parseAssign() }); match(','); } return { t: 'arr', a: items }; }
      if (match('{')) { var props = []; while (!match('}') && pk().k !== 'eof') { if (match('...')) { props.push([null, parseAssign()]); match(','); continue; } var key = pk().k === 's' || pk().k === 'i' || pk().k === 'n' ? String(eat().v) : (eat('['), (function () { var k = parseAssign(); eat(']'); return k; })()); props.push([key, match(':') ? parseAssign() : { t: 'id', n: key }]); match(','); } return { t: 'obj', p: props }; }
      pos += 1; return { t: 'lit', v: undefined };
    }
    function parsePostfix() {
      var node = parsePrimary();
      while (true) {
        if (match('.')) node = { t: 'mem', o: node, p: { t: 'lit', v: eat().v }, oq: false };
        else if (match('?.')) {
          if (match('(')) node = { t: 'call', c: node, a: parseArgs(), oq: true };
          else if (match('[')) { var oidx = parseAssign(); eat(']'); node = { t: 'mem', o: node, p: oidx, oq: true }; }
          else node = { t: 'mem', o: node, p: { t: 'lit', v: eat().v }, oq: true };
        } else if (match('[')) { var idx = parseAssign(); eat(']'); node = { t: 'mem', o: node, p: idx, oq: false }; }
        else if (match('(')) node = { t: 'call', c: node, a: parseArgs(), oq: false };
        else if (pk().v === '++' || pk().v === '--') node = { t: 'upd', op: eat().v, a: node, pre: false }; else break;
      }
      return node;
    }
    function parseUnary() {
      var t = pk();
      if (t.k === 'i' && t.v === 'new') { pos += 1; var c = parsePrimary(); while (match('.')) c = { t: 'mem', o: c, p: { t: 'lit', v: eat().v }, oq: false }; return { t: 'new', c: c, a: match('(') ? parseArgs() : [] }; }
      if (t.v === '!' || t.v === '-' || t.v === '+' || t.v === 'typeof' || t.v === 'void') { pos += 1; return { t: 'un', op: t.v, a: parseUnary() }; }
      if (t.v === '++' || t.v === '--') { pos += 1; return { t: 'upd', op: t.v, a: parseUnary(), pre: true }; }
      return parsePostfix();
    }
    function parseBin(minP) { var l = parseUnary(); while ((prec[pk().v] || 0) >= minP) { var op = eat().v; l = { t: 'bin', op: op, l: l, r: parseBin(prec[op] + 1) }; } return l; }
    function parseCond() { var c = parseBin(1); if (!match('?')) return c; var a = parseAssign(); eat(':'); return { t: 'cond', c: c, a: a, b: parseAssign() }; }
    function parseAssign() { var l = parseCond(), v = pk().v; if (v === '=' || v === '+=' || v === '-=' || v === '*=' || v === '/=') { pos += 1; return { t: 'asgn', op: v, l: l, r: parseAssign() }; } return l; }
    function parseBlock() { eat('{'); var s = []; while (!match('}') && pk().k !== 'eof') { s.push(parseStmt()); } return { t: 'blk', s: s }; }
    function parseVar() { pos += 1; var ds = []; do { ds.push([parsePat(), match('=') ? parseAssign() : null]); } while (match(',')); return { t: 'var', d: ds }; }
    // The statement owns its terminator so the enclosing if can see the following else.
    function endStmt(stmt) { match(';'); return stmt; }
    function parseStmt() {
      if (match(';')) return { t: 'blk', s: [] };
      var t = pk();
      if (t.v === '{') return parseBlock();
      if (t.v === 'var' || t.v === 'let' || t.v === 'const') return endStmt(parseVar());
      if (t.v === 'function') { pos += 1; var fnName = eat().v; return { t: 'var', d: [[{ k: 'id', n: fnName }, { t: 'fn', p: parseParams(), b: parseBlock() }]] }; }
      if (match('return')) return endStmt({ t: 'ret', a: pk().v === ';' || pk().v === '}' || pk().k === 'eof' ? null : parseAssign() });
      if (match('throw')) return endStmt({ t: 'throw', a: parseAssign() });
      if (match('break') || match('continue')) return endStmt({ t: toks[pos - 1].v === 'break' ? 'brk' : 'cnt' });
      if (match('if')) { eat('('); var c = parseAssign(); eat(')'); var th = parseStmt(); return { t: 'if', c: c, th: th, el: match('else') ? parseStmt() : null }; }
      if (match('while')) { eat('('); var wc = parseAssign(); eat(')'); return { t: 'while', c: wc, b: parseStmt() }; }
      if (match('for')) {
        eat('('); var save = pos;
        if (pk().v === 'let' || pk().v === 'const' || pk().v === 'var') { try { pos += 1; var fp = parsePat(); if (match('of')) { var it = parseAssign(); eat(')'); return { t: 'forof', pat: fp, it: it, b: parseStmt() }; } pos = save; } catch { pos = save; } }
        var ini = pk().v === ';' ? null : (pk().v === 'let' || pk().v === 'const' || pk().v === 'var' ? parseVar() : parseAssign()); eat(';'); var fc = pk().v === ';' ? null : parseAssign(); eat(';'); var stp = pk().v === ')' ? null : parseAssign(); eat(')'); return { t: 'for', i: ini, c: fc, s: stp, b: parseStmt() };
      }
      if (match('try')) { var tb = parseBlock(), cp = null, cb = null; if (match('catch')) { if (match('(')) { cp = eat().v; eat(')'); } cb = parseBlock(); } return { t: 'try', b: tb, cp: cp, cb: cb, fb: match('finally') ? parseBlock() : null }; }
      return endStmt({ t: 'expr', e: parseAssign() });
    }
    var prog = []; while (pk().k !== 'eof') { prog.push(parseStmt()); } return { t: 'blk', s: prog };
  }
  function parseMotionExpr(src) { var blk = parseMotion(src); return blk.s[0] && blk.s[0].t === 'expr' ? blk.s[0].e : { t: 'lit', v: undefined }; }
  function runMotionScript(src, compId) {
    var steps = 0, callDepth = 0, ast = parseMotion(src), scope = (win.ExecKit && typeof win.ExecKit._scope === 'function' && compId) ? win.ExecKit._scope(compId) : null;
    var scopedWin = (scope && scope.window) || win, scopedDoc = (scope && scope.document) || doc;
    var rootVars = new Map([['window', scopedWin], ['globalThis', scopedWin], ['document', scopedDoc], ['gsap', (scope && scope.gsap) || win.gsap], ['ExecKit', win.ExecKit], ['__hyperframes', (scope && scope.__hyperframes) || win.__hyperframes], ['Math', Math], ['Object', Object], ['Array', Array], ['Map', Map], ['Set', Set], ['RegExp', RegExp], ['Error', Error], ['TypeError', TypeError], ['RangeError', RangeError], ['Number', Number], ['String', String], ['Boolean', Boolean], ['JSON', JSON], ['parseFloat', parseFloat], ['parseInt', parseInt], ['isNaN', isNaN], ['isFinite', isFinite], ['Infinity', Infinity], ['NaN', NaN], ['undefined', undefined]]);
    function findEnv(env, k) { for (var cur = env; cur; cur = cur.p) if (cur.m.has(k)) return cur.m; return null; }
    function step() { if (++steps > MAX_MOTION_STEPS) throw new Error('Motion step limit'); }
    function applyOp(op, cur, rhs) { return op === '=' ? rhs : op === '+=' ? cur + rhs : op === '-=' ? cur - rhs : op === '*=' ? cur * rhs : cur / rhs; }
    function evalList(list, env) { var o = []; for (var i = 0; i < list.length; i++) { var v = ev(list[i].e, env); if (list[i].sp) { for (var x of (v || [])) o.push(x); } else o.push(v); } return o; }
    function bindPat(pat, val, env) {
      if (pat.k === 'id') { env.m.set(pat.n, val); return; }
      if (pat.k === 'arr') { var arr = Array.from(val || []); for (var i = 0; i < pat.a.length; i++) { var it = pat.a[i]; if (it.k === 'rest') bindPat(it.p, arr.slice(i), env); else if (it.k === 'el') bindPat(it.p, arr[i] !== undefined ? arr[i] : (it.d ? ev(it.d, env) : undefined), env); } return; }
      if (pat.k === 'obj') { var s = val || {}, used = new Set(); for (var j = 0; j < pat.p.length; j++) { var pr = pat.p[j]; if (pr.k === 'rest') { var ro = {}; Object.keys(s).forEach(function (k) { if (!used.has(k) && !FORBIDDEN.has(k)) ro[k] = s[k]; }); env.m.set(pr.n, ro); } else { used.add(pr.key); var pv = !FORBIDDEN.has(pr.key) && s[pr.key] !== undefined ? s[pr.key] : (pr.d ? ev(pr.d, env) : undefined); bindPat(pr.p, pv, env); } } }
    }
    function ev(n, env) {
      if (!n) return undefined; step();
      if (n.t === 'lit') return n.v;
      if (n.t === 'rx') return new RegExp(n.p, n.f);
      if (n.t === 'tpl') { var ts = n.s[0]; for (var ti = 0; ti < n.e.length; ti++) ts += String(ev(n.e[ti], env)) + n.s[ti + 1]; return ts; }
      if (n.t === 'id') { var m = findEnv(env, n.n); return m ? m.get(n.n) : undefined; }
      if (n.t === 'arr') return evalList(n.a, env);
      if (n.t === 'obj') { var o = {}; for (var i = 0; i < n.p.length; i++) { if (n.p[i][0] === null) { var sv = ev(n.p[i][1], env); if (sv !== null && sv !== undefined) { var so = Object(sv); Object.keys(so).forEach(function (sk) { if (!FORBIDDEN.has(sk)) o[sk] = so[sk]; }); } continue; } var k = typeof n.p[i][0] === 'string' ? n.p[i][0] : String(ev(n.p[i][0], env)); if (!FORBIDDEN.has(k)) o[k] = ev(n.p[i][1], env); } return o; }
      if (n.t === 'fn') return function () {
        if (callDepth >= 64) throw new RangeError('Motion call depth limit');
        if (callDepth === 0) steps = 0;
        callDepth += 1;
        var prevComp = win.__execActiveComp; win.__execActiveComp = compId; var child = { p: env, m: new Map() };
        try {
          for (var j = 0; j < n.p.length; j++) { var pm = n.p[j]; if (pm[2]) bindPat(pm[0], Array.prototype.slice.call(arguments, j), child); else bindPat(pm[0], j < arguments.length && arguments[j] !== undefined ? arguments[j] : (pm[1] ? ev(pm[1], child) : undefined), child); }
          var r = exec(n.b, child); return r && r.tag === RETURN ? r.v : undefined;
        } finally { callDepth -= 1; win.__execActiveComp = prevComp; }
      };
      if (n.t === 'new') { var ctor = ev(n.c, env); if (typeof ctor !== 'function' || !SAFE_CTORS.has(ctor)) throw new TypeError('Constructor not allowed'); return Reflect.construct(ctor, evalList(n.a, env)); }
      if (n.t === 'mem') {
        var target = ev(n.o, env);
        if (target == null) { if (n.oq) return undefined; throw new TypeError('Null member'); }
        if (isBlockedNode(target)) throw new TypeError('Forbidden');
        var pk = String(ev(n.p, env));
        if (FORBIDDEN.has(pk) || pk === 'contentWindow' || pk === 'contentDocument' || /^on[a-z]/i.test(pk)) return undefined;
        if (((target === win || target === scopedWin) && BLOCKED_WIN.has(pk)) || (pk === 'location' && (target === doc || target === scopedDoc))) return undefined;
        return target[pk];
      }
      if (n.t === 'call') {
        var args = evalList(n.a, env), fn, ctx, mk = '';
        if (n.c.t === 'mem') {
          ctx = ev(n.c.o, env);
          if (ctx == null && (n.c.oq || n.oq)) return undefined;
          if (isBlockedNode(ctx)) throw new TypeError('Forbidden');
          mk = String(ev(n.c.p, env));
          if (FORBIDDEN.has(mk) || /^on[a-z]/i.test(mk) || ((ctx === win || ctx === scopedWin) && BLOCKED_WIN.has(mk))) return undefined;
          if ((mk === 'createElement' || mk === 'createElementNS') && ctx && typeof ctx.createElement === 'function') {
            var tag = String(mk === 'createElementNS' ? args[1] : args[0] || '').trim().toLowerCase().split(':').pop();
            if (!tag || BLOCKED_TAGS.has(tag)) throw new TypeError('Element not allowed');
          } else if ((mk === 'setAttribute' || mk === 'setAttributeNS') && ctx && typeof ctx.setAttribute === 'function') {
            checkSafeAttr(mk === 'setAttributeNS' ? args[1] : args[0], mk === 'setAttributeNS' ? args[2] : args[1]);
          } else if (mk === 'setAttributeNode' || mk === 'setAttributeNodeNS' || mk === 'insertAdjacentHTML' || mk === 'insertAdjacentElement' || ((mk === 'write' || mk === 'writeln' || mk === 'open') && (ctx === doc || ctx === scopedDoc))) {
            throw new TypeError('Forbidden');
          } else if ((mk === 'appendChild' || mk === 'insertBefore' || mk === 'replaceChild' || mk === 'append' || mk === 'prepend') && ctx && typeof ctx.nodeType === 'number') {
            for (var ai = 0; ai < args.length; ai++) if (isBlockedNode(args[ai])) throw new TypeError('Element not allowed');
          }
          fn = ctx[mk];
        } else fn = ev(n.c, env);
        return typeof fn === 'function' ? fn.apply(ctx, args) : undefined;
      }
      if (n.t === 'un') { if (n.op === 'typeof') { try { return typeof ev(n.a, env); } catch { return 'undefined'; } } var uv = ev(n.a, env); return n.op === '!' ? !uv : n.op === '-' ? -uv : n.op === '+' ? +uv : undefined; }
      if (n.t === 'upd') { var d = n.op === '++' ? 1 : -1; if (n.a.t === 'id') { var um = findEnv(env, n.a.n) || env.m, old = Number(um.get(n.a.n)); um.set(n.a.n, old + d); return n.pre ? old + d : old; } if (n.a.t === 'mem') { var umo = ev(n.a.o, env), ump = String(ev(n.a.p, env)); if (FORBIDDEN.has(ump) || isBlockedNode(umo) || ump === 'outerHTML' || ump === 'innerHTML' || ump === 'srcdoc' || ump === 'location' || /^on[a-z]/i.test(ump)) throw new TypeError('Forbidden'); var uold = Number(umo[ump]); umo[ump] = uold + d; return n.pre ? uold + d : uold; } return 0; }
      if (n.t === 'bin') { if (n.op === '&&') return ev(n.l, env) && ev(n.r, env); if (n.op === '||') return ev(n.l, env) || ev(n.r, env); if (n.op === '??') { var lv = ev(n.l, env); return lv != null ? lv : ev(n.r, env); } var a = ev(n.l, env), b = ev(n.r, env); return n.op === '+' ? a + b : n.op === '-' ? a - b : n.op === '*' ? a * b : n.op === '/' ? a / b : n.op === '%' ? a % b : n.op === '**' ? Math.pow(a, b) : n.op === '<' ? a < b : n.op === '<=' ? a <= b : n.op === '>' ? a > b : n.op === '>=' ? a >= b : n.op === 'in' ? a in b : n.op === 'instanceof' ? a instanceof b : n.op === '===' ? a === b : n.op === '!==' ? a !== b : n.op === '==' ? a == b : a != b; }
      if (n.t === 'cond') return ev(n.c, env) ? ev(n.a, env) : ev(n.b, env);
      var rv = ev(n.r, env);
      if (n.l.t === 'id') { var am = findEnv(env, n.l.n) || env.m, nv = applyOp(n.op, am.get(n.l.n), rv); am.set(n.l.n, nv); return nv; }
      if (n.l.t === 'mem') {
        var mo = ev(n.l.o, env), mp = String(ev(n.l.p, env));
        if (FORBIDDEN.has(mp) || isBlockedNode(mo) || mp === 'outerHTML' || mp === 'srcdoc' || mp === 'location' || /^on[a-z]/i.test(mp)) {
          throw new TypeError('Forbidden');
        }
        if (mp === 'innerHTML') {
          if (n.op === '=' && mo && typeof mo.tagName === 'string') {
            if (rv === '') { while (mo.firstChild) mo.removeChild(mo.firstChild); return ''; }
            if (mo.tagName.toLowerCase() === 'svg' && applySafeSvgPaths(mo, rv)) return rv;
          }
          throw new TypeError('Forbidden');
        }
        if (mo && typeof mo.nodeType === 'number' && (mp === 'src' || mp === 'href' || mp === 'action' || mp === 'formAction')) {
          checkSafeAttr(mp, rv);
        }
        mo[mp] = applyOp(n.op, mo[mp], rv);
        return mo[mp];
      }
      return rv;
    }
    function exec(s, env) {
      if (!s) return null; step();
      if (s.t === 'blk') { var ce = { p: env, m: new Map() }; for (var i = 0; i < s.s.length; i++) { var r = exec(s.s[i], ce); if (r) return r; } return null; }
      if (s.t === 'var') { for (var j = 0; j < s.d.length; j++) bindPat(s.d[j][0], s.d[j][1] ? ev(s.d[j][1], env) : undefined, env); return null; }
      if (s.t === 'expr') { ev(s.e, env); return null; }
      if (s.t === 'ret') return { tag: RETURN, v: s.a ? ev(s.a, env) : undefined };
      if (s.t === 'throw') throw ev(s.a, env);
      if (s.t === 'brk') return { tag: BREAK };
      if (s.t === 'cnt') return { tag: CONTINUE };
      if (s.t === 'if') return ev(s.c, env) ? exec(s.th, env) : (s.el ? exec(s.el, env) : null);
      if (s.t === 'while') { while (ev(s.c, env)) { var wr = exec(s.b, env); if (wr) { if (wr.tag === BREAK) break; if (wr.tag === CONTINUE) continue; return wr; } } return null; }
      if (s.t === 'for') { var fe = { p: env, m: new Map() }; if (s.i) { if (s.i.t === 'var') exec(s.i, fe); else ev(s.i, fe); } while (!s.c || ev(s.c, fe)) { var fr = exec(s.b, fe); if (fr) { if (fr.tag === BREAK) break; if (fr.tag !== CONTINUE) return fr; } if (s.s) ev(s.s, fe); } return null; }
      if (s.t === 'forof') { var list = ev(s.it, env) || []; for (var item of list) { var oe = { p: env, m: new Map() }; bindPat(s.pat, item, oe); var or = exec(s.b, oe); if (or) { if (or.tag === BREAK) break; if (or.tag === CONTINUE) continue; return or; } } return null; }
      if (s.t === 'try') { try { return exec(s.b, env); } catch (err) { if (!s.cb) throw err; return exec(s.cb, { p: env, m: new Map(s.cp ? [[s.cp, err]] : []) }); } finally { if (s.fb) exec(s.fb, env); } }
      return null;
    }
    exec(ast, { p: null, m: rootVars });
  }
  win.__runMotionScript = runMotionScript;
})();
