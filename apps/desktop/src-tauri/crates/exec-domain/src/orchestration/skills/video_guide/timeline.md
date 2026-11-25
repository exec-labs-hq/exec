# Timeline basics

## Vocabulary and units

- **Timeline positions (`start`, `dur`, `at`, `to`, `fadeInF`, `fadeOutF`):** integer frames at the project `fps` (`24`, `25`, `30`, or `60`). `frames = round(seconds * fps)`.
- **Media trim offsets (`inMs`, `durationMs`):** integer milliseconds into the source asset.
- **Settings:** even `width` and `height` from `240` to `3840`, `fps` in `24 | 25 | 30 | 60`. Changing `fps` rescales existing clip `start` and `dur` by rounding.
- **Track kinds and allowed clips** (at most 32 tracks, at most 4 `video` + `overlay` tracks combined, `gainDb` `-60` to `12`):
  - `video`, `overlay`: `type: "media"` with `mediaKind: "video" | "image"`. Images support `stillMotion` (`"none" | "zoom-in" | "zoom-out" | "pan-left" | "pan-right"`).
  - `motion`: `type: "motion"` (`scope: "full" | "overlay"`).
  - `music`, `voice`, `sfx`: `type: "media"` with `mediaKind: "audio"`.
  - `caption`: `type: "caption"` (`style: "pop" | "karaoke" | "lines" | "minimal"`).
- **Pending clips:** place an audio clip with `"pending": "<generation id>"` and `"src": null` while a `video_generate_audio` request runs so the person sees the cut immediately; completion fills `src` automatically.
- **Transitions and overlaps:** clips on one track cannot overlap unless:
  - a `video` or `overlay` clip sets `transition: {"kind": "dissolve" | "fade-black" | "wipe-left" | "wipe-right" | "slide-left" | "slide-right", "frames": N}` and starts exactly `N` frames before the previous clip ends (`N <= min(prev.dur, next.dur) / 2`), or
  - two audio clips overlap by at most `min(prev.fadeOutF, next.fadeInF)`.

## Batching and error recovery

- `video_timeline_edit` takes `1` to `64` ops in `ops` and applies them atomically as one undo step (reverted by `run_id` undo).
- Never pass file paths or URLs; reference registered project media with `{"hash": "<sha1>", "ext": "<ext>"}` (or `{"node": "<id>"}` for legacy scene layers) so the host resolves the asset safely.
- If any op fails, nothing is written and the tool returns `{"error": {"code": "...", "op_index": K, "message": "..."}}` (`invalid_op`, `not_found`, `overlap`, `track_kind`, `locked`, `limit`, `violation`). Fix op `K` and resend the batch once.

## Editable scenes

Place a motion clip with `blockId: "editable-scene"` to start a scene with layers. Some templates, including Agent Relay, supply authored layers. Inspect a clip's current `scene` using `video_timeline_read`.

Use `set` with `patch.scene: {expectedRevision, layers}` to update the complete layer list. Send the last read `scene.revision` as `expectedRevision`. On conflict, read the scene again and reapply the intended change. Edit bound template text in `patch.params`.

The scene and each layer use 0 to 10000 ticks. Layer `start` and `end` are relative to the scene. Keyframe `at` is relative to that layer's interval, so moving a layer carries its animation. Keyframes start at 0 and are sorted by `at`. Each contains `x`, `y`, `scale`, `rotation`, `opacity`, and `ease`. Position values are offsets in scene pixels, rotation is in degrees, and opacity is 0 to 1. On `element` template layers, anchor bounds (`x`, `y`, `width`, `height`, `origin`) are fixed; nudge or animate position, scale, rotation, and opacity in `keyframes` instead. Image layers refer to a registered project image by hash and extension.

## Op cookbook

Set project size/fps, create tracks, and place a pending music bed plus two moving-still B-roll cuts with a 10-frame dissolve:

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30},{"op":"track_add","id":"v_main","kind":"video","name":"Main"},{"op":"track_add","id":"a_music","kind":"music","name":"Music"},{"op":"track_set","id":"a_music","gainDb":-6},{"op":"place","id":"c_bed","track":"a_music","start":0,"clip":{"type":"media","mediaKind":"audio","src":null,"pending":"<generation>","dur":180,"inMs":0,"speed":1,"gain":1,"fadeInF":0,"fadeOutF":30,"fit":"cover","muteSource":false}},{"op":"place","id":"c_intro","track":"v_main","start":0,"clip":{"type":"media","mediaKind":"image","src":{"hash":"0123456789abcdef0123456789abcdef01234567","ext":"png"},"dur":90,"inMs":0,"speed":1,"gain":1,"fadeInF":0,"fadeOutF":0,"fit":"cover","muteSource":false,"stillMotion":"zoom-in"}},{"op":"place","id":"c_broll","track":"v_main","start":80,"clip":{"type":"media","mediaKind":"image","src":{"hash":"fedcba9876543210fedcba9876543210fedcba98","ext":"png"},"dur":90,"inMs":0,"speed":1,"gain":1,"fadeInF":0,"fadeOutF":0,"fit":"cover","muteSource":false,"stillMotion":"pan-right","transition":{"kind":"dissolve","frames":10}}}]}
```

Append at `"end"`, trim start (advances `inMs` on media), split into two clips, set fades/speed, duplicate, replace source from project media, move, and ripple-remove:

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"place","id":"c_clip","track":"v_main","start":"end","clip":{"type":"media","mediaKind":"video","src":{"hash":"1111111111111111111111111111111111111111","ext":"mp4"},"dur":150,"inMs":0,"speed":1,"gain":1,"fadeInF":0,"fadeOutF":15,"fit":"cover","muteSource":false}},{"op":"trim","id":"c_clip","edge":"start","to":180},{"op":"split","id":"c_clip","at":240},{"op":"set","id":"c_clip","patch":{"speed":1.25,"fadeInF":6,"fadeOutF":12,"gain":0.8}},{"op":"duplicate","id":"c_clip","start":360},{"op":"replace_source","id":"c_intro","src":{"hash":"2222222222222222222222222222222222222222","ext":"png"},"keepTrim":true},{"op":"move","id":"c_broll","start":80,"track":"v_main"},{"op":"remove","id":"c_clip","ripple":true}]}
```

Reorder or delete an empty track, and read a bounded frame window:

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"track_add","id":"v_temp","kind":"overlay","name":"Temp"},{"op":"track_move","id":"v_temp","to":0},{"op":"track_remove","id":"v_temp"}]}
```
```call
video_timeline_read {"canvas":"<canvas>","include":["settings","tracks","clips"],"from_f":0,"to_f":300,"limit":200}
```

## Verify loop

Always run `video_timeline_verify` after assembling or re-timing clips:

```call
video_timeline_verify {"canvas":"<canvas>"}
```

How to act on `findings` (`level: "error" | "warn"`):
- `missing_src` / `missing_media`: wait for pending audio generation, `replace_source` from registered project media, or `remove` the broken clip.
- `gap`: close unintended black holes on the main `video` track with `"ripple": true`, `move`, or `trim`.
- `short_clip` (`< 3` frames): `trim` longer or `remove`.
- `past_end` / `muted_track`: trim stray tails or unmute/clean unused tracks with `track_set` / `remove`.
- `speech_over_music` / `silent`: lower music `gainDb` to `-14` dB under voice, or confirm silence is intentional.
- `motion_params`: align `params` keys with declared `paramDefs` before continuing.
