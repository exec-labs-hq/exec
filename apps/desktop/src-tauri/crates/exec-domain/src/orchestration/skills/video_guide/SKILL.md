---
name: exec-video-guide
description: How an agent makes a video on an Exec Canvas: cut clips and images, generate music and voice, write motion graphics, cut a timeline, check it from real frames and hand it over.
---

# Video guide

Use this when the person asks for a video, a motion graphic, a title or animation, music or a voiceover, an app demo, or a cut of clips.
The canvas is the project and it has one timeline. A second video means a second canvas.
The person watches the timeline fill in, so put the shape on it early.
If you have no `canvas_timeline_read` or `canvas_timeline_edit` tools, say so and stop.

## Find the canvas

1. Use the canvas the message names, and no other. Never edit an unnamed canvas, even if `canvas_list` shows it.
2. With none named, reuse the canvas you made in this chat, else `canvas_open` with `create` and a clear title.
3. Pass the canvas id as `canvas` on every tool call.

## The ladder

1. Ask. One message, at most three questions, each with sharp options and your recommendation:
   purpose and platform (sets size and length), look and sound (music, voice, captions), what they already have on the canvas.
   Skip anything the canvas context already answers. If they say "just do it", use: vertical 9:16 (`1080x1920`) for social, else 16:9 (`1920x1080`), `30` fps, 15 seconds, music on, voice off, captions off.
2. Plan. Read the timeline with `canvas_timeline_read`. Set `settings` and add tracks in one `canvas_timeline_edit` batch. Place a pending clip for every planned shot with its frame length so the structure is visible at once.
3. Gather and generate. Inspect existing video or audio layers with `canvas_media_probe` and extract reference stills with `canvas_media_frame` when needed. Generate stills with `canvas_generate_image` and music or voice with `canvas_generate_audio`; wait with `canvas_generation_status`, never by polling other tools. Video clips come from what the person already has on the canvas, because Exec does not generate video yet.
4. Assemble. Place clips from canvas nodes, set order, trims, transitions, gain and fades in atomic `canvas_timeline_edit` batches (1 to 64 ops per call), browse ready-made blocks with `canvas_motion_blocks`, and write editable motion graphics or `ui-demo` clips with `canvas_motion_write`.
5. Check. Inspect `findings` from `canvas_motion_write`, run `canvas_motion_check` on motion clips, run `timeline_verify` through `canvas_call` (discoverable under `canvas_tools` category `timeline`), and inspect rendered timeline frames with `canvas_timeline_look`. Fix every error finding before you report.
6. Hand over. One short sentence: what it is, its length, what to review. Offer export only when ready; call `canvas_render_start` only when asked, and follow it with `canvas_render_status`.

## Never

- Guess an id. Read them first with `canvas_timeline_read`, `canvas_read`, or `canvas_selection`.
- Override a value the person set in the chips (`canvas_models` reports `set_by_person`).
- Regenerate a whole batch because one item failed. Retry that item once with a changed prompt and say so.
- Generate many variants unless the person asked. Paid calls are real. Default to one music track and one voice take.
- Write network code, timers, or random numbers in motion clips.
- Put text closer than 8 percent to an edge, or lower than the bottom 18 percent of a vertical video where platforms overlay controls.
- Say done before the check step passes with zero error findings.

## Numbers that work

- Shot length: 2 to 5 s for social, 4 to 8 s for explainers. Hook in the first 2 s.
- Reading time for on-screen text: at least 0.8 s plus 0.35 s per word. Titles at most 8 words, cards at most 20.
- Transitions: hard cut by default. Dissolve 8 to 12 frames only between scenes that belong together.
- Music under voice: track `gainDb` around `-14` dB. Music alone: `0` to `-6` dB. End music with a 1 s fade (`fadeOutF: 30` at 30 fps).
- Voice scripts: about 2.5 words per second, no stage directions, write numbers as words.

## Exact calls

Each block is a tool and its arguments. `<...>` is an id you already hold.

```call
canvas_timeline_read {"canvas":"<canvas>"}
```
```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1080,"height":1920,"fps":30},{"op":"track_add","kind":"video","name":"Shots"},{"op":"track_add","kind":"motion","name":"Motion"},{"op":"track_add","kind":"music","name":"Music"}]}
```
```call
canvas_generate_image {"canvas":"<canvas>","prompt":"Running shoe on wet asphalt, neon reflections","params":{"aspect_ratio":"9:16"}}
```
```call
canvas_media_probe {"canvas":"<canvas>","node":"<media node>"}
```
```call
canvas_motion_blocks {"canvas":"<canvas>","limit":12}
```
```call
canvas_call {"canvas":"<canvas>","name":"timeline_verify","args":{}}
```
```call
canvas_timeline_look {"canvas":"<canvas>","times":[0,4,8,12,14.5]}
```

Read `timeline.md` before building or editing any timeline, `broll.md` when cutting imported clips, moving stills, or transitions, `music-voice.md` before generating music, voice, or sound effects, `motion.md` and `motion-blocks.md` before writing or parameterizing motion graphics, `ui-demo.md` for interactive product demos from canvas frames, `export.md` before reviewing frames or starting an export, `recipes.md` for a teaser, explainer, UI demo, montage or logo sting, and `troubleshooting.md` when a tool returns an error or a finding.
