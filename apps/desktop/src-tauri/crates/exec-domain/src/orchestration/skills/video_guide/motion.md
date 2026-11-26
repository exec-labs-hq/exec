# Motion graphics

## Fragment contract

A motion clip is an immutable `<template>` fragment (at most `128` KiB) containing scoped CSS, `#root` markup, and one deterministic script that builds a paused GSAP timeline registered on `window.__timelines["$ID"]`. The compiler substitutes `$ID`, `$W`, and `$H`, scopes CSS to `[data-composition-id="..."]`, and namespaces inner element IDs.

Minimal fragment:

```html
<template>
  <style>#root { position:absolute; inset:0; display:grid; place-items:center; } .t { color:#fff; font:700 72px Inter,sans-serif; }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 class="t" id="t">Launch</h1></div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.from('#t', { y: 36, opacity: 0, duration: 0.45, ease: 'power3.out' }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>
```

Fragment with declared parameters:

```html
<template>
  <style>#root { position:absolute; inset:0; padding:8%; } .h { color:var(--p-accent, var(--brand-primary, #ff5a1f)); max-width:18ch; }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 class="h" id="h">Launch</h1></div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const text = ExecKit.param('headline', 'Launch');
    const el = document.querySelector('#h');
    el.textContent = text;
    ExecKit.words(el, { mode: 'words' }).forEach((w, i) => tl.from(w, { y: 32, opacity: 0, duration: 0.4, ease: 'power3.out' }, i * 0.07));
    window.__timelines["$ID"] = tl;
  </script>
</template>
```

## ExecKit reference

Every helper is a pure function of timeline time so frame seeking is exact:
- `ExecKit.id` - active sub-composition id (`"m_<clip>"`); `document` and `gsap` already scope `'#id'`, `'#id' + i`, and `'.class'` selectors to this clip.
- `ExecKit.param('headline', 'Launch')` - reads declared parameter or fallback.
- `ExecKit.brand('primary')` - reads canvas brand CSS variable (`primary`, `text`, `bg`).
- `const rand = ExecKit.rng(42); rand()` - deterministic mulberry32 PRNG in `[0, 1)`.
- `ExecKit.words(el, { mode: 'words' })` - wraps `words`, `chars`, or `lines` into spans.
- `ExecKit.fit(el, { maxWidth: 900, maxHeight: 240, min: 24, max: 96 })` - shrinks font size to fit without layout loops.
- `ExecKit.countUp(tl, el, { from: 0, to: 1200, at: 0.2, dur: 1.2, decimals: 0, prefix: '$', suffix: '%' })` - deterministic numeric counter.
- `ExecKit.typewriter(tl, el, 'Ship faster', { at: 0, cps: 16, caret: true })` - character slice reveal.
- `ExecKit.draw(tl, svgPath, { at: 0, dur: 0.8, ease: 'power2.out' })` - SVG stroke draw-on.
- `ExecKit.stagger(5, 0.08, 'start')` - deterministic offset array.
- `ExecKit.canvasLoop(canvasEl, (ctx, t) => { /* draw at t */ })` - pure `t`-driven 2D canvas redraw.
- `ExecKit.uiDemo.run(tl, { root, steps, cursor: 'arrow', at: 0 })` - deterministic cursor/click/type/zoom choreography.

## Determinism, sanitizer, and lint rules

The preview player and export renderer seek arbitrary frames out of order. Any error finding blocks `video_motion_write` and leaves the timeline untouched:
- `exec_timeline_missing`: register one `gsap.timeline({ paused: true })` on `window.__timelines["$ID"]`; never call `.play()` or `repeat: -1`.
- `exec_nondeterministic`: never call `Date.now`, `performance.now`, `Math.random`, `setTimeout`, `setInterval`, or `requestAnimationFrame`; use `ExecKit.rng(seed)`.
- `exec_no_network`: no `fetch`, `XMLHttpRequest`, `WebSocket`, `import()`, `<link href>`, `@import url(...)`, or remote URLs.
- Forbidden markup: no `<iframe>`, `<object>`, `<embed>`, `<form>`, `<base>`, inline `on*=` attributes, or `javascript:` URLs.
- `exec_webkit_unsupported`: never use `backdrop-filter`, `mix-blend-mode`, `<video>`, `<audio>`, WebGL, or WebGPU inside a motion fragment.
- `exec_param_undeclared` / `exec_param_unused` / `exec_size`: keep fragments within `128` KiB, declare every parameter read, and land end states slightly before `dur` ends.

## Parameters, brand, and check loop

1. Read the project brand colors and font from chat context (`SKILL.md`), then pass colors/fonts as `params` or read `ExecKit.brand(...)`.
2. Keep `params_def` small (`text`, `color`, `number`, `enum`, `image`, `font`, `bool`) with clear labels and defaults.
3. Write or update the clip with `video_motion_write` (`place` creates a clip and auto-creates a `motion` track when none exists; `clip` (with `expected_version`, required) updates code and increments `revision`). Fix any static error finding immediately.
4. Run one `video_motion_check` at a time (never two in parallel; default samples at `0%`, `33%`, `66%`, and the final frame, or pass `at: [0..1]` up to `6` points). It returns static + rendered layout `findings` (`text_overflow`, `off_canvas`, `overlap_text`, `unsafe_zone`, `empty_frame`, `font_fallback`, `load_error`) plus a labeled contact sheet JPEG.
5. Inspect both `findings` and the contact sheet frames. If any error or visual defect appears, update the clip with `video_motion_write` (`clip: "<motion clip>"` with the `expected_version` from `video_timeline_read`) and re-run `video_motion_check` until clean before moving on.
6. To change an existing clip, read it first: `video_timeline_read {"canvas":"<canvas>","clip":"<motion clip>","source":true}` returns the current `html`, `params`, `layers` and a `version`. Edit that source, then call `video_motion_write` with `clip` and `expected_version` set to the version you read. A `conflict` result means nothing was written: `stale_version` means someone changed the clip since you read it (read again and reapply), and `would_discard` lists layers or parameters the person edited that your source would drop (keep them, or pass `allow_discard: true` only after the person explicitly agrees to lose those listed edits; never on your own). Other clips are never touched.
7. To update parameter values without rewriting HTML, call `video_timeline_edit` (`op: "set"`, `patch: {"params": {...}}`); mismatched parameter types surface as `motion_params` in `video_timeline_verify`.

## Anti-patterns to avoid

- Overflowing titles: set `max-width`, allow wrapping, and call `ExecKit.fit`.
- Tweening `display`, `visibility`, `width`, `height`, or `autoAlpha` on `#root`: animate `opacity` and `transform` (`x`, `y`, `scale`) on child elements instead.
- Clipped overshoot or huge `blur(...)` filters: use `radial-gradient` glows instead of `blur(...)` > `24px` on full-frame backdrops, keep text at least `8%` inside frame edges (`18%` above bottom on `9:16`), and draw 2D `<canvas>` only inside `ExecKit.canvasLoop`.

## Exact calls

```call
video_timeline_read {"canvas":"<canvas>"}
```
```call
video_motion_write {"canvas":"<canvas>","html":"<template><style>#root{position:absolute;inset:0;display:grid;place-items:center}#t{color:var(--p-accent,#ff5a1f);font:700 72px Inter,sans-serif}</style><div id=\"root\" data-composition-id=\"$ID\" data-width=\"$W\" data-height=\"$H\"><h1 id=\"t\">Launch</h1></div><script>const tl=gsap.timeline({paused:true});const copy=ExecKit.param('headline','Launch');const accent=ExecKit.param('accent','#ff5a1f');document.querySelector('#t').textContent=copy;document.querySelector('#t').style.color=accent;tl.from('#t',{y:36,opacity:0,duration:0.45,ease:'power3.out'},0);window.__timelines[\"$ID\"]=tl;</script></template>","params":{"headline":"Run faster","accent":"#ff5a1f"},"place":{"start":0,"dur":90},"name":"Hero Title"}
```
```call
video_motion_check {"canvas":"<canvas>","clip":"<motion clip>"}
```
```call
video_motion_check {"canvas":"<canvas>","clip":"<motion clip>","at":[0,0.5,1]}
```
```call
video_motion_write {"canvas":"<canvas>","clip":"<motion clip>","expected_version":"<version from video_timeline_read>","html":"<template><div id=\"root\" data-composition-id=\"$ID\" data-width=\"$W\" data-height=\"$H\"><h1 id=\"t\">Updated</h1></div><script>const tl=gsap.timeline({paused:true});document.querySelector('#t').textContent=ExecKit.param('headline','Updated');tl.from('#t',{opacity:0,duration:0.3},0);window.__timelines[\"$ID\"]=tl;</script></template>","params":{"headline":"Ship today"}}
```
```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"set","id":"<motion clip>","patch":{"params":{"headline":"Final Cut"}}}]}
```
