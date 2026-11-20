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

  win.addEventListener('message', function (e) {
    if (e.data && e.data.source === 'hf-parent' && e.data.type === 'control' && e.data.action === 'set-web-audio-media-disabled') {
      e.data.disabled = true;
    }
  }, true);

  function forceNativeAudioGainOnly() {
    if (typeof win.postMessage === 'function') {
      win.postMessage({
        source: 'hf-parent',
        type: 'control',
        action: 'set-web-audio-media-disabled',
        disabled: true,
        protocolVersion: 1,
        capabilities: ['seconds-time'],
        fps: { numerator: 30, denominator: 1 },
      }, '*');
    }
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
        if (win.gsap && typeof win.gsap.timeline === 'function') {
          var compIds = Object.keys((spec && spec.timelines) || {});
          for (var i = 0; i < compIds.length; i += 1) {
            var cid = compIds[i];
            var calls = spec.timelines[cid] || [];
            var tl = win.gsap.timeline({ paused: true });
            for (var j = 0; j < calls.length; j += 1) {
              var c = calls[j];
              var args = Array.isArray(c.args) ? c.args.slice() : [];
              if (args.length > 0) args[0] = typeof args[0] === 'string' ? args[0] : {};
              if (typeof tl[c.method] === 'function') tl[c.method].apply(tl, args);
            }
            win.__timelines[cid] = tl;
          }
          win.__motionErrors = win.__motionErrors || [];
          var mIds = Object.keys((spec && spec.motionScripts) || {});
          for (var k = 0; k < mIds.length; k += 1) {
            var mid = mIds[k];
            win.__execActiveComp = mid;
            win.__hyperframes = {
              getVariables: function () {
                var m = win.__hfVariablesByComp;
                return m && win.__execActiveComp && m[win.__execActiveComp]
                  ? Object.assign({}, m[win.__execActiveComp])
                  : {};
              },
            };
            try {
              if (typeof win.__runMotionScript === 'function') {
                win.__runMotionScript(spec.motionScripts[mid], mid);
              }
            } catch (err) {
              win.__motionErrors.push({
                compId: mid,
                message: err && err.message ? String(err.message) : String(err),
              });
            } finally {
              win.__execActiveComp = null;
            }
          }
          specApplied = true;
        }
      } catch { /* malformed spec JSON */ }
    }
    if (!win.__timelines.main && win.gsap && typeof win.gsap.timeline === 'function') {
      win.__timelines.main = win.gsap.timeline({ paused: true });
    }
  }

  function releaseMediaElement(el) {
    var cur = el.getAttribute('src');
    if (cur && !el.getAttribute('data-exec-src')) el.setAttribute('data-exec-src', cur);
    try { el.pause(); } catch {}
    if (el.hasAttribute('src')) {
      el.removeAttribute('src');
      try { el.load(); } catch {}
    }
  }

  function syncLiveVideos(t) {
    var videos = Array.from(doc.querySelectorAll('video'));
    for (var i = 0; i < videos.length; i += 1) {
      var c = videos[i].getAttribute('src');
      if (c && !videos[i].getAttribute('data-exec-src')) videos[i].setAttribute('data-exec-src', c);
    }
    if (videos.length <= MAX_LIVE_VIDEOS) return;
    var ranked = videos.map(function (el, idx) {
      var s = Number(el.getAttribute('data-start') || 0);
      var e = s + Math.max(0, Number(el.getAttribute('data-duration') || 0));
      return { el: el, idx: idx, dist: t >= s && t <= e ? 0 : t < s ? s - t : t - e };
    }).sort(function (a, b) { return a.dist - b.dist || a.idx - b.idx; });
    var keep = new Set(ranked.slice(0, MAX_LIVE_VIDEOS).map(function (x) { return x.el; }));
    for (var j = 0; j < videos.length; j += 1) {
      if (keep.has(videos[j])) {
        var sv = videos[j].getAttribute('data-exec-src');
        if (sv && !videos[j].hasAttribute('src')) videos[j].setAttribute('src', sv);
      } else {
        releaseMediaElement(videos[j]);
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
    if (e.data.action === 'sync-window') syncLiveVideos(Number(e.data.timeSeconds) || 0);
    else if (e.data.action === 'release-decoders') {
      var media = Array.from(doc.querySelectorAll('video, audio'));
      for (var i = 0; i < media.length; i += 1) releaseMediaElement(media[i]);
      if (win.parent && typeof win.parent.postMessage === 'function') win.parent.postMessage({ source: 'exec-released', count: media.length }, '*');
    } else if (e.data.action === 'probe-sandbox') {
      var mainTl = win.__timelines && win.__timelines.main;
      var res = { origin: win.origin, cspBeforeEscape: (win.__cspViolations || []).slice(), mainTimelineDuration: mainTl && typeof mainTl.duration === 'function' ? mainTl.duration() : null };
      try { void win.parent.document; res.parentBlocked = false; } catch { res.parentBlocked = true; }
      try { void win.top.document; res.topBlocked = false; } catch { res.topBlocked = true; }
      try { void win.localStorage.length; res.storageBlocked = false; } catch { res.storageBlocked = true; }
      try { await globalThis.fetch('https://example.com'); res.fetchBlocked = false; } catch { res.fetchBlocked = true; }
      res.cspAfterEscape = (win.__cspViolations || []).slice();
      if (win.parent && typeof win.parent.postMessage === 'function') win.parent.postMessage({ source: 'exec-probe', res: res }, '*');
    }
  });
})();
