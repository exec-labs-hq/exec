# Original motion films

Use this when the person describes a new motion graphic or film. The result is an editable cut with its own story, choreography and locally registered media. Use `launch-film.md` for visual direction and `music-voice.md` for the mix. Read the current timeline first. If the person wants a new film and the timeline already has clips, open a new video before building. Work in the existing cut when they ask you to add scenes there.

## Build the picture and sound from one cue sheet

1. Write the visual promise in one sentence. Design a hook, a visible action and payoff, and a closing hold. Give each scene a distinct job and reuse a visual motif across scenes. Decide where generated imagery adds something the editable text, shapes or product UI cannot supply.
2. Choose the project frame rate and make a cue sheet with a row for each named action. Record the scene and its start frame, the visual change, how it connects to the next scene, a hold for reading if needed, and the sound that lands on it. Use absolute integer frames for scene starts. For neighboring shots, derive both ends from the same boundary. For a longer film, save the named scenes in Storyboard and link each scene to its visual clips as it takes shape. Use the approval workflow only when requested. Write a proof scene and inspect it early, while there is still time to change the design.
3. Give paid generations descriptive slot names in your cue sheet, such as hero artwork, score, approval click and closing narration. Call `video_models` once per kind the brief calls for and keep person-set chips. A film can use all four kinds when they have distinct roles. One instrumental bed often gives the entire cut continuity. Use sparse effects as punctuation. Request the shortest duration the chosen model supports and place only the useful transient. Build UI states, text and motion as editable layers or source with controls.
4. Start independent planned generations, using a project-unique `request_id` per take. The example IDs are illustrative. The same ID and inputs recover the original job after a timeout. A new ID can purchase a new take. If a job fails, address that slot and preserve the successful takes. If it was interrupted, check its status before starting a new take. If you receive `media_generation_unavailable`, keep the completed takes and tell the person to try the missing generation later. Do not start another take automatically. Keep already-built scenes visible while assets run.
5. Use `video_generation_status` to get each ready asset. Its registered hash and extension go directly into an image motion parameter or a timeline media source. Use measured duration, not the prompt's requested duration, to decide trims. Plan narration holds from the spoken take. If you can hear a musical accent in playback, place the primary visual reveal on that actual accent. A BPM in a prompt or a waveform peak is not proof of a downbeat.
6. Finish the cut. Put voice, effects and score on separate tracks. Start each effect on its visual cue, trim and fade the score, and give voice headroom. Revisit the cue sheet and move the visual and related audio together when retiming. Make the boundaries readable in motion. Resolve unintended gaps and check the first and last visible frames, both sides of cuts, the action and the payoff. Use `video_motion_check`, `video_timeline_verify` and `video_timeline_look`. Check playback when available, and say which sound choices could not be auditioned.

## Start and place media

Send `text` for voice and `prompt` for image, music or effects. These calls register completed assets without changing the timeline.

```call
video_generate {"canvas":"<canvas>","kind":"image","request_id":"opening-hero-take-1","prompt":"Warm editorial close-up of stacked translucent paper, upper-right subject, room for a title on the left, no lettering"}
```
```call
video_generate {"canvas":"<canvas>","kind":"music","request_id":"film-score-take-1","prompt":"Original instrumental, crisp electronic pulse, restrained under the product action, one satisfying lift and a resolved tail"}
```
```call
video_generate {"canvas":"<canvas>","kind":"sfx","request_id":"approval-click-take-1","prompt":"Short soft mechanical click with a warm confirmation tick, close and dry"}
```
```call
video_generate {"canvas":"<canvas>","kind":"voice","request_id":"closing-voice-take-1","text":"A clearer way to approve what matters."}
```
```call
video_generation_status {"canvas":"<canvas>","generation":"<generation>","wait_s":25}
```

Place ready audio with `video_timeline_edit` on the corresponding track. `src` takes the returned `hash` and `ext`. For example, after creating the effect track, place a one-second take on the action at frame 105 in a 30 fps film. `start`, `dur`, and the fades use frames, while `inMs` uses milliseconds.

```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"place","id":"approval-click","track":"<sfx track>","start":105,"clip":{"type":"media","mediaKind":"audio","src":{"hash":"0123456789abcdef0123456789abcdef01234567","ext":"mp3"},"dur":30,"inMs":0,"speed":1,"gain":0.65,"fadeInF":0,"fadeOutF":3,"fit":"cover","muteSource":false}}]}
```

## Deliver the cut and its editable folder

Keep the finished timeline open. If the brief asks for project files, call `video_project_package` after review. It saves an independent, offline Exec project in Downloads, including the timeline, editable scene source and media. Each save creates a new folder. Give the person its folder name. The same folder can be reopened with **Import motion** in Exec. For a finished MP4, start `video_render_start` when requested and follow `video_render_status` until it settles. Package and render after the last edit so both reflect the reviewed cut.

```call
video_project_package {"canvas":"<canvas>"}
```
