export const EXEC_KIT_UIDEMO_JS = String.raw`/*__EXEC_KIT_PART__*/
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
/*__EXEC_KIT_PART_END__*/`;
