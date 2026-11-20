# Music, Voice, and Sound Effects on Exec Canvas

Use `canvas_models`, `canvas_generate_audio`, and `canvas_generation_status` to create music tracks, spoken voiceovers, and experimental sound effects.

## 1. Discover Models and Person-Set Chips First

Always inspect the catalog and current canvas settings before generating:

```call
canvas_models {"canvas":"<canvas>","kind":"music"}
```
```call
canvas_models {"canvas":"<canvas>","kind":"voice"}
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
canvas_generate_audio {"canvas":"<canvas>","kind":"music","prompt":"Warm minimal acoustic and felt piano, calm and focused, 88 BPM, fingerpicked guitar, space for narration, instrumental","params":{"length_s":30,"instrumental":true}}
```
```call
canvas_generation_status {"canvas":"<canvas>","generation":"<generation>","wait_s":25}
```

## 3. Voiceover Scripts (`kind: "voice"`)

Pass spoken copy in `text` (never `prompt`). Write for the ear:
- Target **about 2.5 words per second** (~37 words for 15s, ~75 words for 30s), with short declarative sentences and numbers written as words (`twenty twenty-six`, `three milliseconds`).
- Pick `voice` by tone from `canvas_models`, use `instructions` for pace and warmth, keep `speed` near `0.95` to `1.1`, and make one call per paragraph for clean timing control.
- Pass up to 3 registered canvas audio node IDs in `refs` only on models that support reference audio.

```call
canvas_generate_audio {"canvas":"<canvas>","kind":"voice","text":"Meet Exec Canvas. Design, motion, and sound in one workspace.","params":{"speed":1.0,"instructions":"Warm, conversational studio narration"}}
```

## 4. Sound Effects (`kind: "sfx"`, Experimental)

SFX models are marked `experimental: true` in `canvas_models {"kind":"sfx"}`.
- Keep cues short (0.5 to 2 s) and concrete: material + action + acoustic space (for example `Soft mechanical key press, matte plastic, close dry mic`).
- Wait with `canvas_generation_status` (`wait_s: 25`) rather than polling other tools; audio jobs can run up to 240 seconds.

```call
canvas_generate_audio {"canvas":"<canvas>","kind":"sfx","prompt":"Soft mechanical key press, matte plastic, close dry mic","params":{"length_s":1}}
```

## 5. Mixing and Ducking Numbers

- **Music gain:** set `gainDb: -14` dB on music tracks under spoken narration, or `0` to `-6` dB when music plays solo.
- **Voice gain:** keep `gainDb: 0` dB on voiceover tracks so speech stays clear and consistent.
- **Ducking under voice:** enable `duck: true` and `duckDb: -12` on the music track via `canvas_timeline_edit` (`op: "track_set"`). Exec applies a `-12` dB duck with a `150` ms attack and `400` ms release refined from speech peaks.
- **Fades and placement:** set `fadeOutF: 30` (1 s fade out at 30 fps, scaled to project `fps`) via `canvas_timeline_edit` (`op: "set"`) when trimming music at a bar line, and pass `place: {"track":"<track>","start":0}` on `canvas_generate_audio` to drop a pending clip straight onto an audio track.

```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"track_set","id":"<music_track>","gainDb":-14,"duck":true,"duckDb":-12}]}
```

## 6. Captions (`canvas_media_transcribe`)

Transcribe any voiceover clip or video clip with speech into word-timed captions (`to_captions: true` creates or reuses a `caption` track aligned to the clip). Wait with `canvas_generation_status`, then tune `style` (`pop`, `karaoke`, `lines`, `minimal`), `position` (`top`, `center`, `bottom`), or `scale`:

```call
canvas_media_transcribe {"canvas":"<canvas>","clip":"<voice_clip>","to_captions":true}
```
```call
canvas_timeline_edit {"canvas":"<canvas>","ops":[{"op":"set","id":"<caption_clip>","patch":{"style":"karaoke","position":"bottom","scale":1.05}}]}
```
