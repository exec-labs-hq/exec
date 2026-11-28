# 3D motion scenes

## Combining 2D HTML and 3D scenes

Use 2D `.html` fragments (`motion.md`) for crisp typography, live UI state changes, cursor proofs, and dense text cards. Use `scene3d` (`version: 1`, `rendererAbi: "motion3d-v1"`, stored as `.motion3d`) for spatial product reveals, camera orbits, PBR materials, studio lighting, `.glb` hardware or icon meshes, and depth particle fields:
- **Sequential 2D-to-3D match cut:** land the outgoing 2D card flat to the frame, then start the incoming `scene3d` clip at tick `0` with matching screen-space card size, brand color, and identity pose (`quat: [0, 0, 0, 1]`) before orbiting the camera or rig into depth.
- **Layered 2D + 3D:** place a full-frame 3D scene (`scope: "full"`, `environment.background` hex) beneath a 2D motion track for sharp headlines, or place a transparent 3D scene (`scope: "overlay"`, `environment.background: null`) over video or UI. Keep at most `2` concurrent 3D clips active on the same frame (`128` MiB total GPU cap).

## Scene3D structure and resource caps

Pass `scene3d` to `video_motion_write` (mutually exclusive with `html` and `from_block`):
- **Header:** `version: 1`, `rendererAbi: "motion3d-v1"`, `durationMs` (`100` to `1800000`), and deterministic integer `seed` (`0` to `2147483647`).
- **Environment (`environment`):** optional `background` (`"#rrggbb"` or `null` for alpha), `exposure` (`0.1` to `5`, default `1`), and `toneMapping` (`"aces"` or `"none"`).
- **Hard caps:** canonical scene JSON `<= 128` KiB (`262144` B wire limit), `.glb` binary `<= 32` MiB, texture edge `<= 2048` px, decoded geometry `<= 200000` triangles and `<= 400000` vertices, `<= 100` draw calls, `<= 64` nodes, `<= 8` lights, `<= 32` materials, `<= 128` channels, `<= 64` keyframes per channel, `<= 512` instances, and `<= 64` cues.
- **Asset safety:** pass `assets` on `video_motion_write` as `{ "<assetKey>": "<40-char lowercase sha1>" }` referencing registered project `.glb` models or `png`/`jpg`/`jpeg`/`webp` textures. Never include `path` or `url` keys anywhere in `scene3d`, `params_def`, or `assets`.

## Cameras, studio lighting, and PBR materials

- **Camera (`camera`):** `kind` is `"perspective"` (`fovDeg` `5` to `140`) or `"orthographic"` (`fovDeg` `5` to `140` plus `orthoHeight` `0.1` to `1000`), with `near` (`0.01` to `100`), `far` (`> near`, `<= 10000`), `position`, `target`, optional `up` (`[0, 1, 0]`), and `rollDeg` (`-360` to `360`).
- **Studio lighting (`lights`):** build readable form with three roles rather than flat ambient light: a `"directional"` or `"spot"` key light (`angleDeg` `1` to `90`, `penumbra` `0` to `1`, `distance`), a soft `"hemisphere"` (`groundColor`) or `"ambient"` fill, and a cool or accent `"spot"` / `"point"` rim (`intensity` `0` to `20`).
- **PBR materials (`materials`):** choose `preset` (`"standard"`, `"matte"`, `"glossy"`, `"metallic"`, `"glass"`, `"unlit"`), `color`, `opacity` (`0` to `1`), `roughness` (`0` to `1`), `metalness` (`0` to `1`), optional `emissive`, `emissiveIntensity` (`0` to `10`), `doubleSided`, and `textureAssetKey` (key in `assets`).

## Scene nodes and parameter bindings

Every entry in `nodes` sets `id`, `name`, optional `parentId` and `visible`, `position`, `rotation` (Euler XYZ degrees), optional unit quaternion override `quat` (`[x, y, z, w]`), positive `scale`, and optional `materialId`:
- `primitive`: `shape` (`"box"`, `"sphere"`, `"cylinder"`, `"plane"`, `"torus"`, `"rounded-card"`) and optional `size` (default `[1, 1, 1]`).
- `group`: empty transform pivot so child nodes orbit or settle together via `parentId`.
- `image-plane`: crisp UI card or screenshot in 3D space with `textureAssetKey`, `width`, and `height`.
- `instanced-particles`: deterministic spatial field with `shape` (`"sphere"`, `"box"`, `"plane"`), `count` (`1` to `512`), `spread`, `instanceScale` (`> 0`), and optional `seedOffset`.
- `glb`: imported glTF 2.0 binary mesh with `modelAssetKey` (key in `assets`), optional animation `clipIndex` (`null` for static), `clipMode` (`"clamp"`, `"loop"`, `"pingpong"`), and `clipSpeed` (`0.1` to `4`).
- `paramBindings`: expose inspector controls by pairing `params_def` with `{ paramKey, targetKind, targetId, property }` (including `color`, `emissiveIntensity`, `textureAssetKey`, and `modelAssetKey`).

## Keyframe channels, cues, and `peaks-v1` audio sync

- **Normalized ticks (`0..10000`):** every channel (`id`, `targetKind`, `targetId`, `property`, `keyframes`) schedules strictly increasing integer `at` ticks across `0..10000` (`SCENE3D_TICKS` across `durationMs`) with `ease` in `"linear"`, `"ease-in"`, `"ease-out"`, `"ease-in-out"`, or `"step"`.
- **Closed animatable properties:**
  - `camera` (`targetId: "camera"`): `position`, `target`, `fovDeg`, `orthoHeight`, `rollDeg`
  - `node`: `position`, `rotation`, `quat` (unit quaternion `[x, y, z, w]` slerp for gimbal-free sweeps), `scale`, `visible`
  - `light`: `intensity`, `position`, `color`
  - `material`: `opacity`, `roughness`, `metalness`, `emissiveIntensity`, `color`
- **Cues (`cues`):** record named beat anchors `{ id, name, atTick }` (`0..10000`) for match cuts, reveals, and holds.
- **Audio sync (`audioBinding`):** react deterministically to a timeline audio or music `MediaClip` via `{ clipId, mode: "amplitude", required, analyzerVersion: "peaks-v1", smoothingFrames, gain, targetKind, targetId, property, min, max }`, where `property` is `"scaleUniform"`, `"emissiveIntensity"`, `"intensity"`, `"fovDelta"`, or `"positionY"` (`smoothingFrames` `0` to `8`, `gain` `0` to `4`). Prefer `required: false` when music may be muted or swapped.

## Verification and revision loop

1. Read existing 3D clips before editing: `video_timeline_read` with `clip` and `source: true` returns `motion` with `kind: "motion3d"`, `renderer_abi: "motion3d-v1"`, `version`, `scene3d`, `assets`, `cues`, and `audio_binding`. Always pass that `expected_version` when updating `clip`.
- **Presets, local media, and granular patches:** list 3D presets via `video_motion_blocks` (`family: "3d"`), place a preset via `video_motion_write` (`from_preset: "product-orbit" | "cards-in-depth" | "audio-pulse"`), import worktree `.glb`/audio/images via `video_media_import`, or patch an existing 3D clip via `video_motion_write` (`clip`, `expected_version`, `patch_3d`: `{"op":"set_camera","patch":{...}}`, `{"op":"set_environment","patch":{...}}`, `{"op":"set_node","nodeId":"...","patch":{"position":...,"scale":...,"size":...}}`, `{"op":"set_material","materialId":"...","patch":{...}}`, `{"op":"set_light","lightId":"...","patch":{...}}`, `{"op":"upsert_keyframe","targetKind":...,"targetId":...,"property":...,"at":...,"ease":...,"value":...}`, `move_keyframe`, `delete_keyframe`, `upsert_cue`, `delete_cue`, `{"op":"set_audio_binding","binding":{...}}`).
2. Run one `video_motion_check` at a time (`at` in `0..1`, up to `6` sample points) to inspect rendered 3D contact sheet frames and findings (`empty_frame`, `load_error`, `unsafe_zone`).
3. Run `video_timeline_verify`, then call `video_timeline_look` (`<= 6` timestamps) on both sides of 2D-to-3D match cuts and settled hero poses to confirm framing, exposure, alpha edges, and silhouette clarity.

## Launch teaser example (2D UI into 3D orbit)

```call
video_motion_write {"canvas":"<canvas>","name":"UI Hook","place":{"start":0,"dur":60},"params_def":[{"key":"headline","type":"text","label":"Headline","default":"Instant proof"},{"key":"accent","type":"color","label":"Accent","default":"#ff5a1f"}],"params":{"headline":"Instant proof","accent":"#ff5a1f"},"html":"<template><style>#root{position:absolute;inset:0;display:grid;place-items:center;background:#0b0d13}#card{width:48%;aspect-ratio:12/7;border-radius:24px;background:#151926;border:2px solid var(--p-accent,#ff5a1f);display:grid;place-items:center}#h{color:#f8fafc;font:700 56px Inter,sans-serif}</style><div id=\"root\" data-composition-id=\"$ID\" data-width=\"$W\" data-height=\"$H\"><div id=\"card\"><h1 id=\"h\">Instant proof</h1></div></div><script>const tl=gsap.timeline({paused:true});const h=document.querySelector('#h');h.textContent=ExecKit.param('headline','Instant proof');document.querySelector('#card').style.borderColor=ExecKit.param('accent','#ff5a1f');tl.from('#card',{scale:0.92,opacity:0,duration:0.45,ease:'power3.out'},0);window.__timelines[\"$ID\"]=tl;</script></template>"}
```
```call
video_motion_write {"canvas":"<canvas>","name":"Product Orbit 3D","scope":"full","place":{"start":60,"dur":120},"assets":{"heroGlb":"0123456789abcdef0123456789abcdef01234567"},"params_def":[{"key":"accent","type":"color","label":"Accent","default":"#ff5a1f"}],"params":{"accent":"#ff5a1f"},"scene3d":{"version":1,"rendererAbi":"motion3d-v1","durationMs":4000,"seed":42,"environment":{"background":"#0b0d13","exposure":1.1,"toneMapping":"aces"},"camera":{"kind":"perspective","fovDeg":38,"near":0.1,"far":200,"position":[0,0,5.2],"target":[0,0,0],"up":[0,1,0],"rollDeg":0},"lights":[{"id":"key","name":"Key","kind":"directional","color":"#ffffff","intensity":2.6,"position":[3,4,5],"target":[0,0,0]},{"id":"rim","name":"Rim","kind":"spot","color":"#6ea8fe","intensity":3.2,"position":[-3,2.5,-2],"target":[0,0,0],"angleDeg":42,"penumbra":0.5,"distance":20},{"id":"fill","name":"Fill","kind":"hemisphere","color":"#cfd8ff","groundColor":"#141824","intensity":0.7}],"materials":[{"id":"heroMat","name":"Hero Card","preset":"metallic","color":"#ff5a1f","opacity":1,"roughness":0.24,"metalness":0.72,"emissive":"#ff5a1f","emissiveIntensity":0.25},{"id":"moteMat","name":"Motes","preset":"unlit","color":"#9ec5fe","opacity":0.6,"roughness":0.5,"metalness":0}],"nodes":[{"id":"rig","name":"Hero Rig","kind":"group","position":[0,0,0],"rotation":[0,0,0],"quat":[0,0,0,1],"scale":[1,1,1]},{"id":"card","name":"Proof Card","parentId":"rig","kind":"primitive","shape":"rounded-card","size":[2.4,1.4,0.08],"position":[0,0,0],"rotation":[0,0,0],"scale":[1,1,1],"materialId":"heroMat"},{"id":"device","name":"Hardware","parentId":"rig","kind":"glb","modelAssetKey":"heroGlb","clipIndex":0,"clipMode":"clamp","clipSpeed":1,"position":[0,0,0.18],"rotation":[0,0,0],"scale":[1,1,1]},{"id":"motes","name":"Field","kind":"instanced-particles","shape":"sphere","count":96,"spread":[6,3.5,4],"instanceScale":0.03,"seedOffset":7,"position":[0,0,-1.2],"rotation":[0,0,0],"scale":[1,1,1],"materialId":"moteMat"}],"channels":[{"id":"camPos","targetKind":"camera","targetId":"camera","property":"position","keyframes":[{"at":0,"ease":"ease-out","value":[0,0,5.2]},{"at":6000,"ease":"ease-in-out","value":[1.2,0.45,4.1]},{"at":10000,"ease":"ease-out","value":[0,0.2,3.8]}]},{"id":"camTarget","targetKind":"camera","targetId":"camera","property":"target","keyframes":[{"at":0,"ease":"linear","value":[0,0,0]},{"at":10000,"ease":"ease-out","value":[0,0.05,0]}]},{"id":"rigQuat","targetKind":"node","targetId":"rig","property":"quat","keyframes":[{"at":0,"ease":"ease-out","value":[0,0,0,1]},{"at":6000,"ease":"ease-in-out","value":[0,0.258819,0,0.965926]},{"at":10000,"ease":"ease-out","value":[0,-0.087156,0,0.996195]}]}],"paramBindings":[{"paramKey":"accent","targetKind":"material","targetId":"heroMat","property":"color"}],"cues":[{"id":"match","name":"Match Cut In","atTick":0},{"id":"settle","name":"Hero Settle","atTick":7500}],"audioBinding":{"clipId":"c_music","mode":"amplitude","required":false,"analyzerVersion":"peaks-v1","smoothingFrames":2,"gain":1.2,"targetKind":"material","targetId":"heroMat","property":"emissiveIntensity","min":0.15,"max":1.4}}}
```
```call
video_motion_check {"canvas":"<canvas>","clip":"<3d clip>","at":[0,0.35,0.75,1]}
```
```call
video_timeline_read {"canvas":"<canvas>","clip":"<3d clip>","source":true}
```
```call
video_motion_write {"canvas":"<canvas>","clip":"<3d clip>","expected_version":"<version from video_timeline_read>","scene3d":{"version":1,"rendererAbi":"motion3d-v1","durationMs":4000,"seed":42,"camera":{"kind":"orthographic","fovDeg":38,"orthoHeight":2.6,"near":0.1,"far":200,"position":[0,0.2,5],"target":[0,0,0]},"lights":[{"id":"key","name":"Key","kind":"directional","color":"#ffffff","intensity":2.4,"position":[2,4,5],"target":[0,0,0]}],"materials":[{"id":"heroMat","name":"Hero Card","preset":"glass","color":"#ffffff","opacity":0.9,"roughness":0.12,"metalness":0.1}],"nodes":[{"id":"card","name":"Proof Card","kind":"primitive","shape":"rounded-card","size":[2.4,1.4,0.08],"position":[0,0,0],"rotation":[0,0,0],"scale":[1,1,1],"materialId":"heroMat"}],"channels":[]}}
```
```call
video_timeline_look {"canvas":"<canvas>","times":[0,1.95,2.05,4.5,5.9]}
```
