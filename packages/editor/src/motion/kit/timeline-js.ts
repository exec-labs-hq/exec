export const EXEC_KIT_TIMELINE_JS = String.raw`/*__EXEC_KIT_PART__*/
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
/*__EXEC_KIT_PART_END__*/`;
