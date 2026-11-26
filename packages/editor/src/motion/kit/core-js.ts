export const EXEC_KIT_CORE_JS = String.raw`/*__EXEC_KIT_PART__*/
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
/*__EXEC_KIT_PART_END__*/`;
