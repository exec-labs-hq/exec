/* ExecKit v0.0.1 - deterministic motion kit for Exec Video */
(function () {
  "use strict";
  var seekListeners = Object.create(null), renderAtByComp = Object.create(null), seekBridgeAttached = false;
  var rawTimelines = typeof WeakMap === 'function' ? new WeakMap() : null;
  function unwrapTl(v) { return (rawTimelines && v && rawTimelines.get(v)) || v; }
  function withCompArgs(compId, fn, args) {
    var prev = win.__execActiveComp;
    win.__execActiveComp = compId;
    try {
      return fn.apply(win, args || []);
    } finally {
      win.__execActiveComp = prev;
    }
  }

  function ensureSeekBridge() {
    if (seekBridgeAttached || typeof win.addEventListener !== 'function') return;
    seekBridgeAttached = true;
    win.addEventListener('hf-seek', function (e) {
      var rootTime = e && e.detail && typeof e.detail.time === 'number' ? e.detail.time : 0;
      var waitUntil = e && e.detail ? e.detail.waitUntil : undefined;
      var ids = Object.keys(seekListeners);
      Object.keys(renderAtByComp).forEach(function (rid) { if (ids.indexOf(rid) === -1) ids.push(rid); });
      for (var i = 0; i < ids.length; i += 1) {
        var cid = ids[i];
        var list = seekListeners[cid], hook = renderAtByComp[cid], hasList = Boolean(list && list.length > 0);
        if (!hasList && typeof hook !== 'function') continue;
        var host = findHost(cid);
        var start = host ? Number(host.getAttribute('data-start') || 0) : 0;
        var dur = host ? Number(host.getAttribute('data-duration') || 0) : 0, pbStart = host ? Number(host.getAttribute('data-playback-start') || host.getAttribute('data-media-start') || 0) : 0;
        var clamped = dur > 0 ? Math.min(rootTime, start + dur) : rootTime;
        var localTime = pbStart + Math.max(0, clamped - start);
        var synthetic = { detail: { time: localTime, waitUntil: waitUntil } };
        if (!hasList) { withCompArgs(cid, hook, [localTime]); continue; }
        for (var j = 0; j < list.length; j += 1) {
          withCompArgs(cid, list[j], [synthetic]);
        }
      }
    });
  }

  function splitSelectorList(sel) {
    var parts = [];
    var depth = 0;
    var quote = '';
    var start = 0;
    for (var i = 0; i < sel.length; i += 1) {
      var ch = sel.charAt(i);
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(sel.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(sel.slice(start));
    return parts;
  }

  function scopeSelector(sel, compId) {
    if (typeof sel !== 'string' || !compId) return sel;
    var trimmedAll = sel.trim();
    if (!trimmedAll) return sel;
    var hostAttr = '[data-composition-id="' + String(compId).replace(/"/g, '\\"') + '"]';
    var realDoc = getDoc();
    var hasInnerRoot = Boolean(realDoc && typeof realDoc.getElementById === 'function' && realDoc.getElementById(compId + '--root'));
    var rootTarget = hasInnerRoot ? ('#' + compId + '--root') : ('#' + compId);
    var compAttrTarget = hasInnerRoot ? ('#' + compId + '--root') : hostAttr;
    var parts = splitSelectorList(sel);
    var out = [];
    for (var i = 0; i < parts.length; i += 1) {
      var part = parts[i].trim();
      if (!part) continue;
      if (/^(?:html|head|body|:root)(?![A-Za-z0-9_-])/i.test(part)) {
        out.push(part);
        continue;
      }
      var mapped = part
        .replace(/\[data-composition-id(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\]]*))?\]/gi, compAttrTarget)
        .replace(/#root(?![A-Za-z0-9_-])/g, rootTarget)
        .replace(/#([A-Za-z_][A-Za-z0-9_-]*)/g, function (full, id) {
          if (id === compId || id.indexOf(compId + '--') === 0) return full;
          return '#' + compId + '--' + id;
        });
      if (
        mapped.indexOf('#' + compId) === -1 &&
        mapped.indexOf(hostAttr) === -1
      ) {
        mapped = hostAttr + ' ' + mapped;
      }
      out.push(mapped);
    }
    return out.join(', ');
  }

  function mapGsapTarget(target, compId) {
    if (typeof target === 'string') return scopeSelector(target, compId);
    if (Array.isArray(target)) {
      var arr = [];
      for (var i = 0; i < target.length; i += 1) {
        arr.push(mapGsapTarget(target[i], compId));
      }
      return arr;
    }
    return target;
  }

  function wrapCompCallback(fn, compId) {
    if (typeof fn !== 'function') return fn;
    return function () {
      var prev = win.__execActiveComp;
      win.__execActiveComp = compId;
      try {
        return fn.apply(this, arguments);
      } finally {
        win.__execActiveComp = prev;
      }
    };
  }

  function wrapGsapVars(vars, compId) {
    if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return vars;
    var cbKeys = ['onUpdate', 'onStart', 'onComplete', 'onRepeat', 'onReverseComplete'];
    var cloned = null;
    for (var i = 0; i < cbKeys.length; i += 1) {
      var k = cbKeys[i];
      if (typeof vars[k] === 'function') {
        if (!cloned) cloned = Object.assign({}, vars);
        cloned[k] = wrapCompCallback(vars[k], compId);
      }
    }
    return cloned || vars;
  }

  function wrapGsapTimeline(tl, compId) {
    if (!tl || typeof tl !== 'object') return tl;
    var raw = unwrapTl(tl);
    var proxy = new Proxy(raw, {
      get: function (obj, prop) {
        if (prop === 'to' || prop === 'from' || prop === 'fromTo' || prop === 'set') {
          var orig = obj[prop];
          if (typeof orig !== 'function') return orig;
          return function () {
            var args = Array.prototype.slice.call(arguments);
            if (args.length > 0) args[0] = mapGsapTarget(args[0], compId);
            if (prop === 'fromTo') {
              if (args.length > 1) args[1] = wrapGsapVars(args[1], compId);
              if (args.length > 2) args[2] = wrapGsapVars(args[2], compId);
            } else if (args.length > 1) {
              args[1] = wrapGsapVars(args[1], compId);
            }
            var res = orig.apply(obj, args);
            return res === obj ? proxy : res;
          };
        }
        if (prop === 'call' || prop === 'eventCallback' || prop === 'add') {
          var origCbMethod = obj[prop];
          if (typeof origCbMethod !== 'function') return origCbMethod;
          return function () {
            var args = Array.prototype.slice.call(arguments);
            for (var i = 0; i < args.length; i += 1) {
              args[i] = typeof args[i] === 'function' ? wrapCompCallback(args[i], compId) : unwrapTl(args[i]);
            }
            var res = origCbMethod.apply(obj, args);
            return res === obj ? proxy : res;
          };
        }
        var val = obj[prop];
        return typeof val === 'function' ? val.bind(obj) : val;
      },
    });
    if (rawTimelines) rawTimelines.set(proxy, raw);
    return proxy;
  }
  function makeScope(compId) {
    var realDoc = getDoc();
    var realGsap = win.gsap || globalThis.gsap || null;
    var scopedDoc = realDoc
      ? new Proxy(realDoc, {
          get: function (doc, prop) {
            if (prop === 'getElementById') {
              return function (id) {
                if (typeof id !== 'string') return doc.getElementById(id);
                if (id.indexOf(compId + '--') !== 0) {
                  var scopedEl = doc.getElementById(compId + '--' + id);
                  if (scopedEl) return scopedEl;
                }
                if (id === 'root' || id === compId) {
                  return doc.getElementById(compId) || findHost(compId) || doc.getElementById(id);
                }
                return doc.getElementById(id);
              };
            }
            if (prop === 'querySelector') {
              return function (sel) {
                if (typeof sel !== 'string') return doc.querySelector(sel);
                var scoped = scopeSelector(sel, compId);
                var hit = doc.querySelector(scoped);
                if (hit) return hit;
                var host = findHost(compId);
                return host && typeof host.querySelector === 'function' ? host.querySelector(sel) : null;
              };
            }
            if (prop === 'querySelectorAll') {
              return function (sel) {
                if (typeof sel !== 'string') return doc.querySelectorAll(sel);
                var scoped = scopeSelector(sel, compId);
                var hits = doc.querySelectorAll(scoped);
                if (hits && hits.length > 0) return hits;
                var host = findHost(compId);
                return host && typeof host.querySelectorAll === 'function' ? host.querySelectorAll(sel) : hits;
              };
            }
            var val = doc[prop];
            return typeof val === 'function' ? val.bind(doc) : val;
          },
        })
      : realDoc;

    var scopedGsap = realGsap
      ? new Proxy(realGsap, {
          get: function (g, prop) {
            if (prop === 'timeline') {
              var origTl = g.timeline;
              if (typeof origTl !== 'function') return origTl;
              return function () {
                return wrapGsapTimeline(origTl.apply(g, arguments), compId);
              };
            }
            if (prop === 'to' || prop === 'from' || prop === 'fromTo' || prop === 'set') {
              var origFn = g[prop];
              if (typeof origFn !== 'function') return origFn;
              return function () {
                var args = Array.prototype.slice.call(arguments);
                if (args.length > 0) args[0] = mapGsapTarget(args[0], compId);
                return origFn.apply(g, args);
              };
            }
            var val = g[prop];
            return typeof val === 'function' ? val.bind(g) : val;
          },
        })
      : realGsap;

    var scopedHf = {
      getVariables: function () {
        var m = win.__hfVariablesByComp;
        return (m && m[compId]) ? Object.assign({}, m[compId]) : {};
      },
    };
    var scopedWin = new Proxy(win, {
      get: function (w, prop) {
        if (prop === 'addEventListener') {
          return function (type, fn, opts) {
            if (type === 'hf-seek' && typeof fn === 'function') {
              if (!seekListeners[compId]) seekListeners[compId] = [];
              if (seekListeners[compId].indexOf(fn) === -1) seekListeners[compId].push(fn);
              ensureSeekBridge();
              return;
            }
            return w.addEventListener(type, fn, opts);
          };
        }
        if (prop === 'removeEventListener') {
          return function (type, fn, opts) {
            if (type === 'hf-seek' && seekListeners[compId]) {
              seekListeners[compId] = seekListeners[compId].filter(function (f) { return f !== fn; });
              return;
            }
            return w.removeEventListener(type, fn, opts);
          };
        }
        if (prop === 'renderAt') return renderAtByComp[compId];
        if (prop === '__hyperframes') return scopedHf;
        if (prop === '__timelines') {
          if (!w.__timelines) w.__timelines = {};
          return new Proxy(w.__timelines, {
            get: function (t, k) { return k === '__execRawTimelines' ? t : t[k]; },
            set: function (t, k, v) { t[k] = unwrapTl(v); return true; },
          });
        }
        var val = w[prop];
        return typeof val === 'function' ? val.bind(w) : val;
      },
      set: function (w, prop, value) {
        if (prop === 'renderAt') { renderAtByComp[compId] = value; ensureSeekBridge(); return true; }
        if (prop === '__timelines') { w.__timelines = (value && value.__execRawTimelines) || value; return true; }
        w[prop] = value;
        return true;
      },
    });
    return { window: scopedWin, document: scopedDoc, gsap: scopedGsap, __hyperframes: scopedHf };
  }
  var win = globalThis.window || globalThis;

  function getDoc() {
    return win.document || globalThis.document || null;
  }

  function resolveCompId() {
    if (typeof win.__execActiveComp === 'string' && win.__execActiveComp.length > 0) {
      return win.__execActiveComp;
    }
    var doc = getDoc();
    if (doc && typeof doc.querySelectorAll === 'function') {
      var hosts = doc.querySelectorAll('[data-composition-id]');
      if (hosts && hosts.length === 1) {
        return hosts[0].getAttribute('data-composition-id') || 'main';
      }
    }
    return 'main';
  }

  function findHost(compId) {
    var doc = getDoc();
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return doc.querySelector('[data-composition-id="' + String(compId).replace(/"/g, '\\"') + '"]');
  }

  function resolveEl(target) {
    if (!target) return null;
    if (typeof target === 'string') {
      var compId = resolveCompId();
      var host = findHost(compId);
      if (host) {
        var trimmed = target.trim();
        if (trimmed === '#root' || trimmed === '#' + compId) return host;
        if (typeof host.querySelector === 'function') {
          var mapped = target
            .replace(/#root(?![A-Za-z0-9_-])/g, '#' + compId)
            .replace(/#([A-Za-z_][A-Za-z0-9_-]*)/g, function (full, id) {
              if (id === compId || id.indexOf(compId + '--') === 0) return full;
              return '#' + compId + '--' + id;
            });
          if (mapped !== target) {
            var hit = host.querySelector(mapped);
            if (hit) return hit;
          }
          var scoped = host.querySelector(target);
          if (scoped) return scoped;
        }
      }
      var doc = getDoc();
      return doc && typeof doc.querySelector === 'function' ? doc.querySelector(target) : null;
    }
    return target;
  }

  function withComp(compId, fn) {
    var prev = win.__execActiveComp;
    win.__execActiveComp = compId;
    try {
      return fn();
    } finally {
      win.__execActiveComp = prev;
    }
  }

  function param(key, fallback) {
    var compId = resolveCompId();
    var byComp = win.__hfVariablesByComp;
    if (byComp && byComp[compId] && Object.prototype.hasOwnProperty.call(byComp[compId], key)) {
      var val = byComp[compId][key];
      if (val !== undefined) return val;
    }
    if (win.__hyperframes && typeof win.__hyperframes.getVariables === 'function') {
      var hfVars = win.__hyperframes.getVariables();
      if (hfVars && Object.prototype.hasOwnProperty.call(hfVars, key) && hfVars[key] !== undefined) {
        return hfVars[key];
      }
    }
    var host = findHost(compId);
    if (host && typeof host.getAttribute === 'function') {
      if (!host.__execParsedVars) {
        var raw = host.getAttribute('data-variable-values');
        try {
          host.__execParsedVars = raw ? JSON.parse(raw) : {};
        } catch (_err) {
          host.__execParsedVars = {};
        }
      }
      if (Object.prototype.hasOwnProperty.call(host.__execParsedVars, key)) {
        var attrVal = host.__execParsedVars[key];
        if (attrVal !== undefined) return attrVal;
      }
    }
    return fallback;
  }

  function brand(token) {
    var prop = '--brand-' + String(token || '').replace(/^--brand-/, '');
    var doc = getDoc();
    var candidates = [findHost(resolveCompId()), doc && doc.getElementById ? doc.getElementById('root') : null, doc ? doc.documentElement : null];
    for (var i = 0; i < candidates.length; i += 1) {
      var el = candidates[i];
      if (!el) continue;
      if (el.style && typeof el.style.getPropertyValue === 'function') {
        var inlineVal = el.style.getPropertyValue(prop);
        if (inlineVal && inlineVal.trim()) return inlineVal.trim();
      }
      if (typeof el.getAttribute === 'function') {
        var styleAttr = el.getAttribute('style') || '';
        var idx = styleAttr.indexOf(prop + ':');
        if (idx !== -1) {
          var slice = styleAttr.slice(idx + prop.length + 1).split(';')[0];
          if (slice && slice.trim()) return slice.trim();
        }
      }
      var gcs = win.getComputedStyle || globalThis.getComputedStyle;
      if (typeof gcs === 'function') {
        try {
          var computed = gcs(el).getPropertyValue(prop);
          if (computed && computed.trim()) return computed.trim();
        } catch (_err) { /* ignore */ }
      }
    }
    return '';
  }

  function rng(seed) {
    var a = 0;
    if (typeof seed === 'string') {
      var h = 2166136261 >>> 0;
      for (var i = 0; i < seed.length; i += 1) {
        h ^= seed.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      a = h >>> 0;
    } else {
      a = Number(seed || 0) >>> 0;
    }
    return function nextRandom() {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function words(target, opts) {
    var el = resolveEl(target);
    var doc = getDoc();
    if (!el || !doc) return [];
    var mode = (opts && opts.mode) || 'words';
    var rawText = (typeof el.getAttribute === 'function' && el.getAttribute('data-exec-raw-text')) || el.textContent || '';
    if (typeof el.setAttribute === 'function') el.setAttribute('data-exec-raw-text', rawText);
    el.textContent = '';
    var spans = [];

    if (mode === 'chars') {
      var chars = Array.from(rawText);
      for (var c = 0; c < chars.length; c += 1) {
        var ch = chars[c];
        var s = doc.createElement('span');
        s.className = 'exec-char';
        s.style.display = 'inline-block';
        s.textContent = ch === ' ' ? '\u00a0' : ch;
        el.appendChild(s);
        spans.push(s);
      }
      return spans;
    }

    if (mode === 'lines') {
      var maxLineChars = Math.max(8, Math.floor(((el.clientWidth || 0) > 0 ? el.clientWidth : 480) / 14));
      var paragraphs = rawText.split(/\r?\n/);
      var linesOut = [];
      for (var p = 0; p < paragraphs.length; p += 1) {
        var parts = paragraphs[p].trim().split(/\s+/).filter(Boolean);
        var cur = '';
        for (var k = 0; k < parts.length; k += 1) {
          var next = cur ? cur + ' ' + parts[k] : parts[k];
          if (cur && next.length > maxLineChars) {
            linesOut.push(cur);
            cur = parts[k];
          } else {
            cur = next;
          }
        }
        if (cur) linesOut.push(cur);
      }
      for (var l = 0; l < linesOut.length; l += 1) {
        var lineSpan = doc.createElement('span');
        lineSpan.className = 'exec-line';
        lineSpan.style.display = 'block';
        lineSpan.textContent = linesOut[l];
        el.appendChild(lineSpan);
        spans.push(lineSpan);
      }
      return spans;
    }

    var tokens = rawText.split(/(\s+)/);
    for (var i = 0; i < tokens.length; i += 1) {
      var tok = tokens[i];
      if (!tok) continue;
      if (/^\s+$/.test(tok)) {
        el.appendChild(doc.createTextNode(tok));
      } else {
        var wSpan = doc.createElement('span');
        wSpan.className = 'exec-word';
        wSpan.style.display = 'inline-block';
        wSpan.textContent = tok;
        el.appendChild(wSpan);
        spans.push(wSpan);
      }
    }
    return spans;
  }

  function fit(target, opts) {
    var el = resolveEl(target);
    var cfg = opts || {};
    var min = typeof cfg.min === 'number' ? cfg.min : 12;
    var max = typeof cfg.max === 'number' ? cfg.max : 96;
    var maxW = typeof cfg.maxWidth === 'number' && cfg.maxWidth > 0 ? cfg.maxWidth : 1920;
    var maxH = typeof cfg.maxHeight === 'number' && cfg.maxHeight > 0 ? cfg.maxHeight : 1080;
    if (!el || !el.style) return min;
    var textLen = Math.max(1, String(el.textContent || '').trim().length);
    var lo = min;
    var hi = max;
    var best = min;
    for (var step = 0; step < 12; step += 1) {
      var mid = Math.round((lo + hi) * 50) / 100;
      el.style.fontSize = mid + 'px';
      var sw = typeof el.scrollWidth === 'number' && el.scrollWidth > 0 ? el.scrollWidth : textLen * mid * 0.56;
      var sh = typeof el.scrollHeight === 'number' && el.scrollHeight > 0 ? el.scrollHeight : mid * 1.25;
      if (sw <= maxW && sh <= maxH) {
        best = mid;
        lo = mid + 0.5;
      } else {
        hi = mid - 0.5;
      }
      if (lo > hi) break;
    }
    el.style.fontSize = best + 'px';
    return best;
  }
  function countUp(tl, target, opts) {
    var el = resolveEl(target);
    if (!tl || !el) return;
    var cfg = opts || {};
    var fromVal = typeof cfg.from === 'number' ? cfg.from : 0;
    var toVal = typeof cfg.to === 'number' ? cfg.to : 100;
    var at = typeof cfg.at === 'number' ? cfg.at : 0;
    var dur = typeof cfg.dur === 'number' ? cfg.dur : 1;
    var decimals = typeof cfg.decimals === 'number' ? Math.max(0, Math.min(6, Math.floor(cfg.decimals))) : 0;
    var prefix = cfg.prefix != null ? String(cfg.prefix) : '';
    var suffix = cfg.suffix != null ? String(cfg.suffix) : '';
    var ease = cfg.ease || 'power2.out';
    var state = { v: fromVal };
    var render = function () {
      el.textContent = prefix + Number(state.v).toFixed(decimals) + suffix;
    };
    render();
    if (typeof tl.set === 'function' && at > 0) {
      tl.set(state, { v: fromVal, onUpdate: render }, 0);
    }
    if (typeof tl.to === 'function') {
      tl.to(state, { v: toVal, duration: dur, ease: ease, onUpdate: render }, at);
    }
  }

  function typewriter(tl, target, text, opts) {
    var el = resolveEl(target);
    if (!tl || !el) return;
    var cfg = opts || {};
    var chars = Array.from(String(text != null ? text : ''));
    var at = typeof cfg.at === 'number' ? cfg.at : 0;
    var cps = typeof cfg.cps === 'number' && cfg.cps > 0 ? cfg.cps : 16;
    var dur = typeof cfg.dur === 'number' && cfg.dur > 0 ? cfg.dur : Math.max(0.05, chars.length / cps);
    var showCaret = cfg.caret !== false;
    var state = { p: 0 };
    var render = function () {
      var clamped = Math.max(0, Math.min(1, state.p));
      var n = Math.round(clamped * chars.length);
      var slice = chars.slice(0, n).join('');
      el.textContent = showCaret && n < chars.length ? slice + '|' : slice;
    };
    render();
    if (typeof tl.to === 'function') {
      tl.to(state, { p: 1, duration: dur, ease: 'none', onUpdate: render }, at);
    }
  }

  function draw(tl, target, opts) {
    var pathEl = resolveEl(target);
    if (!tl || !pathEl || !pathEl.style) return;
    var cfg = opts || {};
    var at = typeof cfg.at === 'number' ? cfg.at : 0;
    var dur = typeof cfg.dur === 'number' ? cfg.dur : 0.8;
    var ease = cfg.ease || 'power2.inOut';
    var len = typeof pathEl.getTotalLength === 'function'
      ? pathEl.getTotalLength()
      : Number((pathEl.getAttribute && pathEl.getAttribute('data-length')) || 300);
    pathEl.style.strokeDasharray = String(len);
    pathEl.style.strokeDashoffset = String(len);
    if (typeof tl.fromTo === 'function') {
      tl.fromTo(pathEl.style, { strokeDashoffset: len }, { strokeDashoffset: 0, duration: dur, ease: ease }, at);
    } else if (typeof tl.to === 'function') {
      tl.to(pathEl.style, { strokeDashoffset: 0, duration: dur, ease: ease }, at);
    }
  }

  function stagger(n, each, from) {
    var count = Math.max(0, Math.floor(Number(n) || 0));
    var step = typeof each === 'number' ? each : 0.08;
    var origin = 0;
    if (from === 'end') origin = Math.max(0, count - 1);
    else if (from === 'center') origin = (count - 1) / 2;
    else if (typeof from === 'number') origin = from;
    var out = [];
    for (var i = 0; i < count; i += 1) {
      out.push(Math.round(Math.abs(i - origin) * step * 1000000) / 1000000);
    }
    return out;
  }

  var pendingCanvasLoops = Object.create(null);

  function bindCanvasLoopToTimeline(tl, compId, canvas, ctx, drawFn) {
    var host = findHost(compId);
    var dur = Number(
      (host && host.getAttribute && host.getAttribute('data-duration')) ||
      (tl && typeof tl.duration === 'function' && tl.duration()) ||
      5
    ) || 5;
    if (tl && typeof tl.to === 'function') {
      var state = { t: 0 };
      tl.to(
        state,
        {
          t: dur,
          duration: dur,
          ease: 'none',
          onUpdate: function () { drawFn(ctx, state.t, canvas); },
        },
        0,
      );
    } else if (tl && typeof tl.eventCallback === 'function') {
      tl.eventCallback('onUpdate', function () {
        var t = typeof tl.time === 'function' ? tl.time() : 0;
        drawFn(ctx, t, canvas);
      });
    }
  }

  function flushCanvasLoops(compId) {
    var id = compId || resolveCompId();
    var list = pendingCanvasLoops[id];
    if (!list || list.length === 0) return;
    delete pendingCanvasLoops[id];
    var tl = win.__timelines && win.__timelines[id];
    if (!tl) return;
    for (var i = 0; i < list.length; i += 1) {
      bindCanvasLoopToTimeline(tl, id, list[i].canvas, list[i].ctx, list[i].draw);
    }
  }

  function canvasLoop(first, second, third) {
    var hasTl = typeof third === 'function';
    var compId = resolveCompId();
    var canvas = resolveEl(hasTl ? second : first);
    var drawFn = hasTl ? third : second;
    if (!canvas || typeof drawFn !== 'function') return;
    var ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx) return;
    drawFn(ctx, 0, canvas);
    var tl = hasTl ? first : (win.__timelines && win.__timelines[compId]);
    if (tl) {
      bindCanvasLoopToTimeline(tl, compId, canvas, ctx, drawFn);
    } else {
      if (!pendingCanvasLoops[compId]) pendingCanvasLoops[compId] = [];
      pendingCanvasLoops[compId].push({ canvas: canvas, ctx: ctx, draw: drawFn });
    }
  }
  function resolveDemoTarget(root, target) {
    if (!target || !root) return { x: 0, y: 0, el: null };
    if (typeof target.x === 'number' && typeof target.y === 'number') {
      return { x: target.x, y: target.y, el: null };
    }
    var found = null;
    if (typeof target.name === 'string' && typeof root.querySelector === 'function') {
      found = root.querySelector('[data-name="' + target.name.replace(/"/g, '\\"') + '"]');
    } else if (typeof target.selector === 'string' && typeof root.querySelector === 'function') {
      found = root.querySelector(target.selector);
    }
    if (!found) return { x: 0, y: 0, el: null };
    if (typeof found.getBoundingClientRect === 'function' && typeof root.getBoundingClientRect === 'function') {
      var rRect = root.getBoundingClientRect();
      var fRect = found.getBoundingClientRect();
      if (fRect && (fRect.width > 0 || fRect.height > 0)) {
        return {
          x: fRect.left - rRect.left + fRect.width / 2,
          y: fRect.top - rRect.top + fRect.height / 2,
          el: found,
        };
      }
    }
    return { x: Number(found.offsetLeft || 0) + 12, y: Number(found.offsetTop || 0) + 12, el: found };
  }

  function ensureCursorLayer(root, cursorStyle) {
    var doc = getDoc();
    if (!doc || !root) return null;
    var existing = typeof root.querySelector === 'function' ? root.querySelector('[data-exec-cursor]') : null;
    if (existing) return existing;
    var wrap = doc.createElement('div');
    wrap.setAttribute('data-exec-cursor', String(cursorStyle || 'arrow'));
    wrap.style.position = 'absolute';
    wrap.style.left = '0px';
    wrap.style.top = '0px';
    wrap.style.width = '24px';
    wrap.style.height = '24px';
    wrap.style.pointerEvents = 'none';
    wrap.style.zIndex = '9999';
    wrap.innerHTML =
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none">' +
      '<path d="M4 3L20 11.5L12.5 13.5L9.5 21L4 3Z" fill="#111827" stroke="#ffffff" stroke-width="1.75" stroke-linejoin="round"/>' +
      '</svg>' +
      '<div data-exec-ripple="1" style="position:absolute;left:-8px;top:-8px;width:24px;height:24px;border-radius:9999px;border:2px solid #3b82f6;opacity:0;transform:scale(0.4)"></div>';
    root.appendChild(wrap);
    return wrap;
  }

  function ensureHighlightLayer(root) {
    var doc = getDoc();
    if (!doc || !root) return null;
    var existing = typeof root.querySelector === 'function' ? root.querySelector('[data-exec-highlight]') : null;
    if (existing) return existing;
    var box = doc.createElement('div');
    box.setAttribute('data-exec-highlight', '1');
    box.style.position = 'absolute';
    box.style.pointerEvents = 'none';
    box.style.border = '2px solid #3b82f6';
    box.style.borderRadius = '8px';
    box.style.opacity = '0';
    box.style.zIndex = '9998';
    root.appendChild(box);
    return box;
  }

  function runUiDemo(tl, opts) {
    if (!tl || !opts) return;
    var root = resolveEl(opts.root);
    if (!root) return;
    var baseAt = typeof opts.at === 'number' ? opts.at : 0;
    var steps = Array.isArray(opts.steps) ? opts.steps.slice(0, 64) : [];
    var cursorEl = ensureCursorLayer(root, opts.cursor || 'arrow');
    var rippleEl = cursorEl && cursorEl.querySelector ? cursorEl.querySelector('[data-exec-ripple]') : null;
    var highlightEl = ensureHighlightLayer(root);
    var cursorPos = { x: 0, y: 0 };
    var scrollPos = { y: 0 };
    var zoomState = { s: 1 };

    var applyCursor = function () {
      if (cursorEl && cursorEl.style) {
        cursorEl.style.transform = 'translate3d(' + cursorPos.x.toFixed(2) + 'px,' + cursorPos.y.toFixed(2) + 'px,0)';
      }
    };
    applyCursor();

    for (var i = 0; i < steps.length; i += 1) {
      var step = steps[i];
      if (!step || typeof step.t !== 'number') continue;
      var tAt = baseAt + Math.max(0, step.t);

      if (step.do === 'move') {
        var dest = resolveDemoTarget(root, step.to);
        var moveDur = typeof step.dur === 'number' ? step.dur : 0.6;
        tl.to(cursorPos, { x: dest.x, y: dest.y, duration: moveDur, ease: 'power2.inOut', onUpdate: applyCursor }, tAt);
      } else if (step.do === 'click') {
        var clickTarget = resolveDemoTarget(root, step.on);
        tl.set(cursorPos, { x: clickTarget.x, y: clickTarget.y, onUpdate: applyCursor }, tAt);
        if (rippleEl && rippleEl.style) {
          var rippleProxy = { p: 0 };
          tl.to(
            rippleProxy,
            {
              p: 1,
              duration: 0.35,
              ease: 'power2.out',
              onUpdate: function () {
                rippleEl.style.opacity = String(Math.max(0, 1 - rippleProxy.p));
                rippleEl.style.transform = 'scale(' + (0.4 + rippleProxy.p * 1.4).toFixed(2) + ')';
              },
            },
            tAt,
          );
        }
      } else if (step.do === 'type') {
        var intoTarget = resolveDemoTarget(root, step.into);
        if (intoTarget.el) {
          var typeChars = Array.from(String(step.text || ''));
          var cps = typeof step.cps === 'number' && step.cps > 0 ? step.cps : 14;
          var typeDur = Math.max(0.05, typeChars.length / cps);
          var typeProxy = { p: 0 };
          var targetNode = intoTarget.el;
          tl.to(
            typeProxy,
            {
              p: 1,
              duration: typeDur,
              ease: 'none',
              onUpdate: function () {
                var n = Math.round(Math.max(0, Math.min(1, typeProxy.p)) * typeChars.length);
                var nextStr = typeChars.slice(0, n).join('');
                if ('value' in targetNode) targetNode.value = nextStr;
                targetNode.textContent = nextStr;
              },
            },
            tAt,
          );
        }
      } else if (step.do === 'scroll') {
        var byPx = Number(step.by || 0);
        var scrollDur = typeof step.dur === 'number' ? step.dur : 0.7;
        var nextY = scrollPos.y - byPx;
        tl.to(
          scrollPos,
          {
            y: nextY,
            duration: scrollDur,
            ease: 'power2.inOut',
            onUpdate: function () {
              if (root.style) root.style.transform = 'translateY(' + scrollPos.y.toFixed(2) + 'px)';
            },
          },
          tAt,
        );
      } else if (step.do === 'zoom') {
        var scaleVal = typeof step.scale === 'number' && step.scale > 0 ? step.scale : 1;
        var zoomDur = typeof step.dur === 'number' ? step.dur : 0.7;
        var zoomOrigin = step.to ? resolveDemoTarget(root, step.to) : { x: 0, y: 0 };
        if (root.style && step.to) {
          root.style.transformOrigin = zoomOrigin.x.toFixed(1) + 'px ' + zoomOrigin.y.toFixed(1) + 'px';
        }
        tl.to(
          zoomState,
          {
            s: scaleVal,
            duration: zoomDur,
            ease: 'power2.inOut',
            onUpdate: function () {
              if (root.style) root.style.transform = 'scale(' + zoomState.s.toFixed(4) + ')';
            },
          },
          tAt,
        );
      } else if (step.do === 'highlight' && highlightEl && highlightEl.style) {
        var hlTarget = resolveDemoTarget(root, step.on);
        var hlDur = typeof step.dur === 'number' ? step.dur : 0.8;
        var hlProxy = { o: 0 };
        tl.set(
          highlightEl.style,
          { left: (hlTarget.x - 40) + 'px', top: (hlTarget.y - 20) + 'px', width: '80px', height: '40px' },
          tAt,
        );
        tl.to(
          hlProxy,
          {
            o: 1,
            duration: Math.min(0.2, hlDur / 2),
            onUpdate: function () { highlightEl.style.opacity = String(hlProxy.o); },
          },
          tAt,
        );
      }
    }
  }
  var kit = {
    get id() { return resolveCompId(); },
    _flush: flushCanvasLoops,
    withComp: withComp,
    param: param,
    brand: brand,
    rng: rng,
    words: words,
    fit: fit,
    countUp: countUp,
    typewriter: typewriter,
    draw: draw,
    stagger: stagger,
    _scope: makeScope,
    canvasLoop: canvasLoop,
    uiDemo: { run: runUiDemo }
  };
  win.ExecKit = kit;
  globalThis.ExecKit = kit;
})();
