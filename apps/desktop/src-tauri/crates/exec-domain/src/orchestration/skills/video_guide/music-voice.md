# Music, voice, and sound effects in Exec

For new films, use the asset-generation workflow in `original-motion.md`. The examples below use `video_generate_audio` when you want to put a pending clip directly on the timeline. Use `video_models` before paying for a generation and `video_generation_status` to check its result.

## 1. Discover Models and Person-Set Chips First

Always inspect the catalog and current canvas settings before generating:

```call
video_models {"canvas":"<canvas>","kind":"music"}
```
```call
video_models {"canvas":"<canvas>","kind":"voice"}
```

- `current.model`: the active model for this canvas. Do not override it unless the person asks for a specific model.
- `current.set_by_person`: parameters the person explicitly pinned in the composer option chips. Never override keys listed in `set_by_person`; only fill parameters left on `Auto`.
- Never silently substitute another paid model if a requested or saved model is unavailable. Report the message and let the person choose.

## 2. Music Prompts (`kind: "music"`)

Formula: **Genre + mood + tempo (BPM) + instruments + energy arc by section + instrumental or vocals + length**.

Three worked prompts:
- **Upbeat product:** `Crisp indie electronic, confident and buoyant, 118 BPM, punchy synth bass, tight rimshot groove, bright marimba plucks, clean 2-bar intro into a driving verse and lifted chorus, instrumental, clean dry mix`
- **Calm explainer:** `Warm minimal acoustic and felt piano, calm and focused, 88 BPM, fingerpicked nylon guitar, soft upright bass, steady gentle pulse with space for spoken narration, instrumental`
- **Cinematic reveal:** `Modern cinematic electronic, expectant then triumphant, 96 BPM, deep sub-bass pulse, warm analog brass swells and subtle strings, sparse intro building to a wide crest at 10s, instrumental`

Model notes:
- `openrouter:google/lyria-3-pro-preview`: full song (`length_s` 5 to 180, `instrumental: true` by default). Upstream Lyria Pro can return a ~60s arrangement even when a shorter `length_s` is requested; Exec records non-destructive `trimOutMs` and `fadeOutMs` automatically. When a track is too long on a timeline, trim at a bar line and add a 1s fade out; never regenerate just for length.
- `openrouter:google/lyria-3-clip-preview`: fixed 30s cue (`length_s: 30`, `instrumental: true`). Choose Clip when a concise 30s bed is enough.

```call
video_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Warm minimal acoustic and felt piano, calm and focused, 88 BPM, fingerpicked guitar, space for narration, instrumental","params":{"length_s":30,"instrumental":true}}
```
```call
video_generation_status {"canvas":"<canvas>","generation":"<generation>","wait_s":25}
```

### Select and cut a product-film cue

**Worked example.** Glean Agents uses one continuous stereo bed. A recurring pulse persists through the title, UI, and report. The bed drops away around 59 to 60 s as the final wordmark holds. Use that shape as a reference for a fresh cue.

1. Name the cue points in the action script: first visual hook, main product result, and close. Choose a track with a clear pulse, enough room for the UI to read, and a musical ending that fits the final hold. For a 10 to 15 s teaser, favor a track that establishes its rhythm immediately.
2. Prefer an appropriate track the person supplied or already has in the project for use in this film. Treat audio in a style reference as analysis material unless the person supplies it for reuse. If generating a track, describe the feel, instrumentation and how the arrangement changes at your cue points. Example: "Original buoyant minimal electronic instrumental, tight dry percussion and warm bass, immediate pulse under the hook, lighter texture under the product action, one clean lift on the result, short resolving tail under the wordmark."
3. Trim the chosen cue to an actual phrase, then listen with picture in Exec when playback is available. Align the reveal or result to a clear accent and let other edits follow reading time. Use the chosen track's actual accent times. Round each cue's absolute timeline time to the nearest frame so rounding does not build up across the cut.
4. Keep UI sounds sparse so the main interaction is easy to follow. Preview the tail against the final hold and check the rendered mix leaves headroom. If all you can inspect is waveform or timeline placement, report that limit and leave audible sync for playback review.

## 3. Voiceover Scripts (`kind: "voice"`)

Pass spoken copy in `text` (never `prompt`). Write for the ear:
- Target **about 2.5 words per second** (~37 words for 15s, ~75 words for 30s), with short declarative sentences and numbers written as words (`twenty twenty-six`, `three milliseconds`).
- Pick `voice` by tone from `video_models`, use `instructions` for pace and warmth, keep `speed` near `0.95` to `1.1`, and make one call per paragraph for clean timing control.
- Pass up to 3 settled audio clip IDs from the current timeline in `refs` only on models that support reference audio.

```call
video_generate_audio {"canvas":"<canvas>","kind":"voice","text":"Meet Exec Canvas. Design, motion, and sound in one workspace.","params":{"speed":1.0,"instructions":"Warm, conversational studio narration"}}
```

## 4. Sound Effects (`kind: "sfx"`, Experimental)

SFX models are marked `experimental: true` in `video_models {"kind":"sfx"}`.
- Keep cues short (0.5 to 2 s) and concrete: material + action + acoustic space (for example `Soft mechanical key press, matte plastic, close dry mic`).
- Wait with `video_generation_status` (`wait_s: 25`) rather than polling other tools; audio jobs can run up to 240 seconds.

```call
video_generate_audio {"canvas":"<canvas>","kind":"sfx","prompt":"Soft mechanical key press, matte plastic, close dry mic","params":{"length_s":1}}
```

## 5. Mixing and Ducking Numbers

- **Music gain:** set `gainDb: -14` dB on music tracks under spoken narration, or `0` to `-6` dB when music plays solo.
- **Voice gain:** keep `gainDb: 0` dB on voiceover tracks so speech stays clear and consistent.
- **Ducking under voice:** enable `duck: true` and `duckDb: -12` on the music track via `video_timeline_edit` (`op: "track_set"`). Exec applies a `-12` dB duck with a `150` ms attack and `400` ms release refined from speech peaks.
- **Fades and placement:** set `fadeOutF: 30` (1 s fade out at 30 fps, scaled to project `fps`) via `video_timeline_edit` (`op: "set"`) when trimming music at a bar line, and pass `place: {"track":"<track>","start":0}` on `video_generate_audio` to drop a pending clip straight onto an audio track.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"track_set","id":"<music_track>","gainDb":-14,"duck":true,"duckDb":-12}]}
```

## 6. Captions (`video_media_transcribe`)

Transcribe any voiceover clip or video clip with speech into word-timed captions (`to_captions: true` creates or reuses a `caption` track aligned to the clip). Wait with `video_generation_status`, then tune `style` (`pop`, `karaoke`, `lines`, `minimal`), `position` (`top`, `center`, `bottom`), or `scale`:

```call
video_media_transcribe {"canvas":"<canvas>","clip":"<voice_clip>","to_captions":true}
```
```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"set","id":"<caption_clip>","patch":{"style":"karaoke","position":"bottom","scale":1.05}}]}
```
