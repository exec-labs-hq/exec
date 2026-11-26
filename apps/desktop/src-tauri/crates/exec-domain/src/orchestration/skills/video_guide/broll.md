# Cutting B-roll, moving stills, and transitions

B-roll in Exec combines imported video clips on the canvas with canvas images animated as slow moving stills (`stillMotion`).

## Rhythm and shot selection

- **Hook early:** open on motion or a crisp close-up in the first 2 seconds.
- **Vary shot scale:** alternate wide context, medium action, and tight detail so adjacent hard cuts never jump on the same framing.
- **Cut on action:** trim `inMs` and `dur` so the cut lands as movement starts or settles, holding the hero product shot 1 to 2 seconds longer than setup shots, and end on the product.
- **Constant speed:** speed ramps do not exist; use constant `speed` between `0.5` and `2` (`0.25` to `4` supported) for slow-motion texture or brisk UI/process coverage, and set `fit` (`"cover"` or `"contain"`).

## Sequencing imported media and fitting to music

- Inspect existing timeline clips and imported media with `video_timeline_read` and `video_media_probe` (by `clip`, `hash`, or `media`).
- Order shots intentionally before passing media or layer ids to `from_nodes` (or placing clips with `src: {"hash": "<sha1>", "ext": "<ext>"}`).
- `place` accepts `from_nodes` with `layout: "sequence"`, optional `gap` (frames), `stillMotion` (applied to images; images default to 3 s = `3 * fps` frames), `transition`, and `fit_to_music` (an audio clip id).
- `fit_to_music` trims the tail of the sequence so it ends at the chosen audio clip's end without ever stretching video past its source length.

```call
video_timeline_read {"canvas":"<canvas>"}
```
```call
video_media_probe {"canvas":"<canvas>","clip":"<video clip>"}
```
```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30},{"op":"track_add","id":"v_main","kind":"video","name":"Main"},{"op":"track_add","id":"m_bed","kind":"music","name":"Music","at":1},{"op":"track_set","id":"m_bed","gainDb":-6,"duck":true,"duckDb":-12},{"op":"place","track":"m_bed","start":0,"clip":{"id":"c_music","type":"media","mediaKind":"audio","src":{"node":"<music node>"},"dur":600,"fadeOutF":30}},{"op":"place","track":"v_main","start":0,"from_nodes":["<clip 1>","<still 1>","<clip 2>","<still 2>","<clip 3>"],"layout":"sequence","stillMotion":"zoom-in","transition":{"kind":"dissolve","frames":10},"fit_to_music":"c_music"}]}
```

## Moving stills, transitions, and source replacement

- **Moving stills (`stillMotion` on images):** `"zoom-in"` for focus reveals, `"zoom-out"` for establishing context, `"pan-left"` or `"pan-right"` for wide screenshots or architecture, `"none"` for clean static cards. Alternate directions on back-to-back stills.
- **Transitions:** hard cut by default. Use `"dissolve"` (`8` to `12` frames at 30 fps) between scenes that share mood or time; `"fade-black"` for chapter breaks; `"wipe-left"`, `"wipe-right"`, `"slide-left"`, or `"slide-right"` sparingly for energetic comparisons. Transition frames `N` must stay at most half of the shorter adjacent clip (`N <= min(prev.dur, next.dur) / 2`).
- **Replace source:** swap a shot while keeping timeline timing and `inMs` trim with `replace_source` and `"keepTrim": true`.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"set","id":"<still clip>","patch":{"stillMotion":"pan-right","fit":"cover"}},{"op":"set","id":"<video clip>","patch":{"speed":1.25,"muteSource":true}},{"op":"replace_source","id":"<video clip>","src":{"node":"<alt video node>"},"keepTrim":true}]}
```
```call
video_timeline_verify {"canvas":"<canvas>"}
```

## Safe zones for overlays and captions

Keep titles, callouts, and captions inside these margins so platform chrome never covers them:

| Aspect | Resolution | Top / side margin | Bottom margin |
| --- | --- | --- | --- |
| `9:16` vertical | `1080x1920` | at least `8%` (`86 px` sides, `154 px` top) | at least `18%` (`346 px`) |
| `16:9` widescreen | `1920x1080` | at least `8%` (`154 px` sides, `86 px` top) | at least `10%` (`108 px`) |
| `1:1` square | `1080x1080` | at least `8%` (`86 px` all sides) | at least `12%` (`130 px`) |
