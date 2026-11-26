export const EXEC_KIT_SCOPE_JS = String.raw`/*__EXEC_KIT_PART__*/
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
/*__EXEC_KIT_PART_END__*/`;
