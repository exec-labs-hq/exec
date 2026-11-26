export const EXEC_KIT_SCOPE_JS = String.raw`/*__EXEC_KIT_PART__*/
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
        .replace(/#root(?![A-Za-z0-9_-])/g, '#' + compId)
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

  function wrapGsapTimeline(tl, compId) {
    if (!tl || typeof tl !== 'object') return tl;
    return new Proxy(tl, {
      get: function (obj, prop) {
        if (prop === 'to' || prop === 'from' || prop === 'fromTo' || prop === 'set') {
          var orig = obj[prop];
          if (typeof orig !== 'function') return orig;
          return function () {
            var args = Array.prototype.slice.call(arguments);
            if (args.length > 0) args[0] = mapGsapTarget(args[0], compId);
            var res = orig.apply(obj, args);
            return res === obj ? wrapGsapTimeline(obj, compId) : res;
          };
        }
        var val = obj[prop];
        return typeof val === 'function' ? val.bind(obj) : val;
      },
    });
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
                if (id === 'root' || id === compId) {
                  return doc.getElementById(compId) || findHost(compId) || doc.getElementById(id);
                }
                if (id.indexOf(compId + '--') !== 0) {
                  var scopedEl = doc.getElementById(compId + '--' + id);
                  if (scopedEl) return scopedEl;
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

    return { document: scopedDoc, gsap: scopedGsap };
  }
/*__EXEC_KIT_PART_END__*/`;
