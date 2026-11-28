# Programmatic 3D motion, multi-cut music, and offline packages

Use this chapter when asked to create a 3D animation with music from scratch, slice and pace multiple musical sections to 3D beats, or hand over an offline `.exec-motion` project folder.

## 1. Directing 3D scenes with 2D match cuts

Pair `motion-3d.md` (`scene3d`, `version: 1`, `rendererAbi: "motion3d-v1"`) with `motion.md` (`.html` fragments) so each medium does what it does best:
- **Camera and quaternion sweeps:** choose `"perspective"` (`fovDeg` `28` to `38` for distortion-free hero framing) or `"orthographic"` (`orthoHeight` `0.1` to `1000` for isometric stacks). Parent meshes under a `"group"` rig and animate `quat` (`[x, y, z, w]`) across integer ticks `0..10000`. Keep consecutive quaternions in the same hemisphere (`dot(prev, next) >= 0`, negating `next` when `< 0`) so slerp takes the shortest arc without gimbal lock.
- **Warm/cool three-point PBR rig:** combine `environment` (`background` hex or `null` for alpha, `exposure` `1.0` to `1.25`, `toneMapping: "aces"`) with a warm `"directional"` key (`"#fff4e6"`), a `"hemisphere"` sky/ground fill, and a cool or accent `"spot"` rim (`angleDeg` `25` to `45`, `penumbra` `0.5` to `0.8`). Mix `"standard"`, `"metallic"`, `"glass"`, and `"glossy"` materials across `primitive` (`"rounded-card"`, `"box"`, `"sphere"`, `"torus"`, `"plane"`), `"instanced-particles"` (`count <= 512`), and self-contained binary `"glb"` models (`0x46546C67` glTF 2.0 header, 4-byte-padded JSON + BIN chunks with embedded PNGs, zero external URIs or extensions).
- **2D-to-3D match cut (`<= 2` concurrent 3D clips):** size the incoming 3D card at tick `0` (`quat: [0, 0, 0, 1]`) using `worldH = 2 * camZ * tan(fovDeg * pi / 360)` so it matches the outgoing 2D `.html` card frame-for-frame before orbiting into depth.

## 2. Multi-section music, phrase slicing, and beat stretching

Build dynamic soundtracks rather than one static loop or flat test tone:
- **Generate contrasting sections:** inspect `video_models` first (never overriding `set_by_person`), then generate an atmospheric intro cue, a driving rhythmic build, or crisp accent SFX with `video_generate` or `video_generate_audio` (`music-voice.md`), waiting via `video_generation_status`.
- **Programmatic multi-stem WAV synthesis (offline scripts):** when synthesizing `.wav` cues in Node or Python for an offline package, render stereo 44.1 kHz 16-bit PCM with polyphonic Maj9/m9 chord voicings, ADSR envelopes, sub-bass harmonics, stereo-panned plucked arpeggios, drum transients, risers, and `tanh` soft-clipping - never flat single-sine test beeps.
- **Cut specific bars with `inMs`:** slice into the strongest musical phrase of each generated song by setting `inMs = round((startBar * beatsPerBar * 60000) / sourceBpm)` on each audio `MediaClip`.
- **Stretch and crossfade across timeline frames:** pace a slice with `speed` (`0.25` to `4.0`, e.g. `targetBpm / sourceBpm`) and `dur = round(((segmentMs / speed) / 1000) * fps)`. Two audio clips on the same `music` track may overlap by `N` frames when `N <= min(prev.fadeOutF, next.fadeInF)` for a smooth bar-line crossfade. Set solo music `gainDb` to `-4` dB (with `fadeOutF: fps` on the ending tail), or `-14` dB with `duck: true` and `duckDb: -12` under voice.
- **Lock `cues` and `peaks-v1` `audioBinding` to beats:** map a source beat timestamp `beatMs` to timeline frame `beatF = clipStartF + round((((beatMs - inMs) / speed) / 1000) * fps)`, then convert `beatF` inside a 3D clip (`[mStartF, mStartF + mDurF]`) to `atTick = round(((beatF - mStartF) / mDurF) * 10000)`. Record `cues` at downbeats and set `audioBinding` (`mode: "amplitude"`, `analyzerVersion: "peaks-v1"`, `required: false`) to drive `"emissiveIntensity"`, `"scaleUniform"`, `"intensity"`, `"fovDelta"`, or `"positionY"`.

## 3. Packaging and `.exec-motion` v2 folder structure

In live Editor chats, always build through `video_*` tools and call `video_project_package` after verification when the person asks for an offline editable project folder. It writes `<slug>-<8hex>.exec-motion/` to Downloads for **Import motion**:
- `motion-project.json`: `{ "format": "exec-motion", "version": 2, "rendererAbi": "motion3d-v1" }` when any `.motion3d` clip is present (`"version": 1` when 2D-only).
- `canvas.json`: `schema: 3` when any `.motion3d` clip is present (`schema: 1` when 2D-only), `engine: "exec-studio@1"`, sorted `media` records (registered audio, image, and video with SHA-1 `hash`, `ext`, `bytes`, `durationMs`), `pages`, and `timeline` (`settings`, `tracks`, and `clips` with `source: { "hash": "<sha1>", "ext": "motion3d", "bytes": N }`).
- `pages/001-page-1.jsonl` and `media/<sha1[0..2]>/<sha1>.<ext>` storing SHA-1 content-addressed `.motion3d`, `.html`, `.glb`, `.wav`/`.mp3`, and `.png` blobs.

## End-to-end 3D + multi-cut music calls

```call
video_open {"create":{"title":"Spatial Audio Teaser"}}
```
```call
video_motion_blocks {"canvas":"<canvas>","family":"3d"}
```
```call
video_media_import {"canvas":"<canvas>","file":"audio/intro-pad.wav"}
```
```call
video_media_import {"canvas":"<canvas>","file":"audio/pulse-build.wav"}
```
```call
video_media_import {"canvas":"<canvas>","file":"models/hero-device.glb"}
```
```call
video_timeline_edit {"canvas":"<canvas>","ops":[{"op":"settings","width":1920,"height":1080,"fps":30},{"op":"track_add","id":"m_main","kind":"motion","name":"3D Motion"},{"op":"track_add","id":"a_music","kind":"music","name":"Score"},{"op":"track_set","id":"a_music","gainDb":-4},{"op":"place","id":"c_intro_bed","track":"a_music","start":0,"clip":{"type":"media","mediaKind":"audio","name":"Intro Pad","src":{"hash":"1111111111111111111111111111111111111111","ext":"wav"},"dur":96,"inMs":2000,"speed":1,"gain":0.9,"fadeInF":6,"fadeOutF":18,"fit":"cover","muteSource":false}},{"op":"place","id":"c_drop_bed","track":"a_music","start":84,"clip":{"type":"media","mediaKind":"audio","name":"Pulse Build","src":{"hash":"2222222222222222222222222222222222222222","ext":"wav"},"dur":156,"inMs":8000,"speed":1.05,"gain":1,"fadeInF":18,"fadeOutF":30,"fit":"cover","muteSource":false}}]}
```
```call
video_motion_write {"canvas":"<canvas>","name":"Orbit Pulse 3D","scope":"full","place":{"track":"m_main","start":0,"dur":240},"assets":{"heroGlb":"3333333333333333333333333333333333333333"},"scene3d":{"version":1,"rendererAbi":"motion3d-v1","durationMs":8000,"seed":7,"environment":{"background":"#0b0d13","exposure":1.15,"toneMapping":"aces"},"camera":{"kind":"perspective","fovDeg":34,"near":0.1,"far":200,"position":[0,0.4,5.4],"target":[0,0,0],"up":[0,1,0],"rollDeg":0},"lights":[{"id":"key","name":"Warm Key","kind":"directional","color":"#fff4e6","intensity":2.8,"position":[3,4,5],"target":[0,0,0]},{"id":"fill","name":"Sky Fill","kind":"hemisphere","color":"#dbeafe","groundColor":"#141824","intensity":0.55},{"id":"rim","name":"Cool Rim","kind":"spot","color":"#6ea8fe","intensity":4.2,"position":[-4,2.5,-3.5],"target":[0,0,0],"angleDeg":38,"penumbra":0.7,"distance":18}],"materials":[{"id":"rimMat","name":"Pulse Ring","preset":"metallic","color":"#ff5a1f","opacity":1,"roughness":0.22,"metalness":0.9,"emissive":"#ff5a1f","emissiveIntensity":0.8}],"nodes":[{"id":"rig","name":"Orbit Rig","kind":"group","position":[0,0,0],"rotation":[0,0,0],"quat":[0,0,0,1],"scale":[1,1,1]},{"id":"hero","name":"Product Mesh","parentId":"rig","kind":"glb","modelAssetKey":"heroGlb","position":[0,0,0],"rotation":[0,0,0],"scale":[1,1,1]},{"id":"halo","name":"Beat Halo","parentId":"rig","kind":"primitive","shape":"torus","size":[1.8,0.06,1.8],"position":[0,0,0],"rotation":[75,0,0],"scale":[1,1,1],"materialId":"rimMat"}],"channels":[{"id":"rigSpin","targetKind":"node","targetId":"rig","property":"quat","keyframes":[{"at":0,"ease":"ease-in-out","value":[0,0,0,1]},{"at":3500,"ease":"ease-in-out","value":[0,0.382683,0,0.92388]},{"at":10000,"ease":"ease-out","value":[0,0.707107,0,0.707107]}]}],"cues":[{"id":"cueDrop","name":"Build Drop","atTick":3500}],"audioBinding":{"clipId":"c_drop_bed","mode":"amplitude","required":false,"analyzerVersion":"peaks-v1","smoothingFrames":2,"gain":1.3,"targetKind":"material","targetId":"rimMat","property":"emissiveIntensity","min":0.4,"max":2.6}}}
```
```call
video_motion_check {"canvas":"<canvas>","clip":"<3d clip>","at":[0,0.35,0.7,1]}
```
```call
video_timeline_look {"canvas":"<canvas>","times":[0,1.4,2.8,5.2,7.9]}
```
```call
video_project_package {"canvas":"<canvas>"}
```
```call
video_motion_write {"canvas":"<canvas>","clip":"<3d clip>","expected_version":"<version from video_timeline_read>","patch_3d":[{"op":"set_camera","patch":{"fovDeg":32}},{"op":"upsert_keyframe","channelId":"ch-fov","targetKind":"camera","targetId":"camera","property":"fovDeg","at":5000,"ease":"ease-in-out","value":29}]}
```
```call
video_open {"create":{"title":"Imported Spatial Teaser","import_motion":"exports/spatial-teaser.exec-motion"}}
```
