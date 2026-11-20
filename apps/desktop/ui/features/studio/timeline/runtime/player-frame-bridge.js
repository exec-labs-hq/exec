(function () {
  var win = globalThis.window || globalThis;
  var doc = globalThis.document;
  if (!doc) return;
  var MAX_LIVE_VIDEOS = 3;
  var specApplied = false;
  win.__cspViolations = [];
  doc.addEventListener('securitypolicyviolation', function (e) {
    win.__cspViolations.push(e.violatedDirective);
  });

  // Intercept in capture phase so WebAudio decodeAudioData/fetch on <audio> stays disabled in WKWebView (R5/R18).
  win.addEventListener(
    'message',
    function (e) {
      if (
        e.data &&
        e.data.source === 'hf-parent' &&
        e.data.type === 'control' &&
        e.data.action === 'set-web-audio-media-disabled'
      ) {
        e.data.disabled = true;
      }
    },
    true,
  );

  function forceNativeAudioGainOnly() {
    if (typeof win.postMessage !== 'function') return;
    win.postMessage(
      {
        source: 'hf-parent',
        type: 'control',
        action: 'set-web-audio-media-disabled',
        disabled: true,
        protocolVersion: 1,
        capabilities: ['seconds-time'],
        fps: { numerator: 30, denominator: 1 },
      },
      '*',
    );
  }

  function normalizeTarget(raw) {
    return typeof raw === 'string' ? raw : {};
  }

  function applyTimelineSpec() {
    if (specApplied) return;
    win.__timelines = win.__timelines || {};
    var specEl = doc.getElementById('exec-timeline-spec');
    if (specEl && specEl.textContent) {
      try {
        var spec = JSON.parse(specEl.textContent);
        if (spec && spec.variablesByComp && Object.keys(spec.variablesByComp).length > 0) {
          win.__hfVariablesByComp = Object.assign({}, win.__hfVariablesByComp || {}, spec.variablesByComp);
        }
        if (spec && spec.timelines && win.gsap && typeof win.gsap.timeline === 'function') {
          var compIds = Object.keys(spec.timelines);
          for (var i = 0; i < compIds.length; i += 1) {
            var compId = compIds[i];
            var calls = spec.timelines[compId] || [];
            var tl = win.gsap.timeline({ paused: true });
            for (var j = 0; j < calls.length; j += 1) {
              var c = calls[j];
              var args = Array.isArray(c.args) ? c.args.slice() : [];
              if (args.length > 0) args[0] = normalizeTarget(args[0]);
              if (c.method === 'fromTo' && typeof tl.fromTo === 'function') tl.fromTo.apply(tl, args);
              else if (c.method === 'to' && typeof tl.to === 'function') tl.to.apply(tl, args);
              else if (c.method === 'set' && typeof tl.set === 'function') tl.set.apply(tl, args);
            }
            win.__timelines[compId] = tl;
          }
          specApplied = true;
        }
      } catch { /* ignore malformed spec */ }
    }
    if (!win.__timelines.main && win.gsap && typeof win.gsap.timeline === 'function') {
      win.__timelines.main = win.gsap.timeline({ paused: true });
    }
  }

  function rememberSources() {
    var videos = Array.from(doc.querySelectorAll('video'));
    for (var i = 0; i < videos.length; i += 1) {
      var v = videos[i];
      var cur = v.getAttribute('src');
      if (cur && !v.getAttribute('data-exec-src')) v.setAttribute('data-exec-src', cur);
    }
    return videos;
  }

  function clipDistance(el, t) {
    var start = Number(el.getAttribute('data-start') || 0);
    var dur = Number(el.getAttribute('data-duration') || 0);
    var end = start + Math.max(0, dur);
    return t >= start && t <= end ? 0 : t < start ? start - t : t - end;
  }

  function releaseMediaElement(el) {
    var cur = el.getAttribute('src');
    if (cur && !el.getAttribute('data-exec-src')) el.setAttribute('data-exec-src', cur);
    try { el.pause(); } catch { /* ignore */ }
    if (el.hasAttribute('src')) {
      el.removeAttribute('src');
      try { el.load(); } catch { /* ignore */ }
    }
  }

  function syncLiveVideos(timeSeconds) {
    var videos = rememberSources();
    if (videos.length <= MAX_LIVE_VIDEOS) return;
    var ranked = videos
      .map(function (el, index) { return { el: el, index: index, dist: clipDistance(el, timeSeconds) }; })
      .sort(function (a, b) { return a.dist - b.dist || a.index - b.index; });
    var keep = new Set(ranked.slice(0, MAX_LIVE_VIDEOS).map(function (item) { return item.el; }));
    for (var i = 0; i < videos.length; i += 1) {
      var v = videos[i];
      if (keep.has(v)) {
        var saved = v.getAttribute('data-exec-src');
        if (saved && !v.hasAttribute('src')) v.setAttribute('src', saved);
      } else {
        releaseMediaElement(v);
      }
    }
  }

  applyTimelineSpec();
  forceNativeAudioGainOnly();
  syncLiveVideos(0);

  doc.addEventListener('DOMContentLoaded', function () {
    applyTimelineSpec();
    forceNativeAudioGainOnly();
    syncLiveVideos(0);
  });

  win.addEventListener('message', async function (e) {
    if (!e.data || e.data.source !== 'exec-player') return;
    if (e.data.action === 'sync-window') {
      syncLiveVideos(Number(e.data.timeSeconds) || 0);
    } else if (e.data.action === 'release-decoders') {
      var media = Array.from(doc.querySelectorAll('video, audio'));
      for (var i = 0; i < media.length; i += 1) releaseMediaElement(media[i]);
      if (win.parent && typeof win.parent.postMessage === 'function') {
        win.parent.postMessage({ source: 'exec-released', count: media.length }, '*');
      }
    } else if (e.data.action === 'probe-sandbox') {
      var mainTl = win.__timelines && win.__timelines.main;
      var res = {
        origin: win.origin,
        cspBeforeEscape: (win.__cspViolations || []).slice(),
        mainTimelineDuration: mainTl && typeof mainTl.duration === 'function' ? mainTl.duration() : null,
      };
      try { void win.parent.document; res.parentBlocked = false; } catch { res.parentBlocked = true; }
      try { void win.top.document; res.topBlocked = false; } catch { res.topBlocked = true; }
      try { void win.localStorage.length; res.storageBlocked = false; } catch { res.storageBlocked = true; }
      try { await globalThis.fetch('https://example.com'); res.fetchBlocked = false; } catch { res.fetchBlocked = true; }
      res.cspAfterEscape = (win.__cspViolations || []).slice();
      if (win.parent && typeof win.parent.postMessage === 'function') {
        win.parent.postMessage({ source: 'exec-probe', res: res }, '*');
      }
    }
  });
})();
