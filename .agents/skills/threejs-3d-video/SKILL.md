---
name: threejs-3d-video
description: Author cinematic Three.js Scene3D (.motion3d) animations, self-contained binary .glb assets, multi-song cut and stretched soundtracks, and human-editable .exec-motion v2 projects.
---

# Skill: Programmatic Three.js 3D Video (`Scene3D` / `.motion3d`) & Soundtrack Direction

Use this skill whenever asked to create a 3D animation with music, a mixed 2D/3D product launch teaser, a spatial hardware/card reveal, or an importable `.exec-motion` v2 Editor project folder. Every output MUST be a deterministic, human-editable Exec Editor timeline - never a hardcoded screen-recorded browser page.

## Choose Your Authoring Path

1. **Live MCP Surface (inside Exec Video chats):** Open or create a project via `video_open`, place/edit 3D `.motion3d` and 2D `.html` clips via `video_motion_write`, cut and stretch multi-song stems via `video_timeline_edit`, audit rendered frames via `video_motion_check` + `video_timeline_verify` + `video_timeline_look`, and export an offline `.exec-motion` folder via `video_project_package`.
2. **Direct Workspace `.exec-motion` v2 Directory Generation (CLI / repo agents):** Synthesize `.motion3d` JSON, binary `.glb` models, `.html` UI cards, and multi-song `.wav` stems directly on disk inside `<slug>-<8hex>.exec-motion/` (`motion-project.json` v2 + `canvas.json` schema `3` + `pages/001-page-1.jsonl` + SHA-1 `media/<sha1[0..2]>/<sha1>.<ext>`) for one-click **Import motion** in the Editor. Full synthesis and directory builder code lives in [`references/programmatic-audio-and-directory.md`](references/programmatic-audio-and-directory.md).

---

## Part 1: `Scene3D` v1 (`.motion3d`) Contract & Resource Caps

Every 3D motion clip serializes a canonical `Scene3D` JSON document (`ext: "motion3d"`, stored at `media/<sha1[0..2]>/<sha1>.motion3d`):

- **Top-level fields:** `version: 1`, `rendererAbi: "motion3d-v1"`, `durationMs` (`100..1800000`), integer `seed` (`0..2147483647`), optional `environment`, `camera`, `lights`, `materials`, `nodes`, `channels`, optional `paramBindings`, optional `cues`, and optional `audioBinding`.
- **Hard runtime budgets (enforced on write, import, preview, and export):**
  - Canonical `.motion3d` JSON `<= 131,072` B (`128` KiB; MCP wire cap `262,144` B)
  - Binary `.glb` asset `<= 33,554,432` B (`32` MiB), texture edge `<= 2048` px
  - Decoded geometry `<= 200,000` triangles, `<= 400,000` vertices, `<= 100` draw calls
  - Active 3D concurrency `<= 2` overlapping `.motion3d` clips on any frame (`128` MiB aggregate GPU cap)
  - Counts: `<= 64` nodes, `<= 8` lights, `<= 32` materials, `<= 128` channels, `<= 64` keyframes/channel, `<= 512` instanced particles per node, `<= 64` cues, `<= 32` asset bindings.
- **Strict asset safety:** NEVER place `path` or `url` keys anywhere inside `scene3d`, `params_def`, `assets`, or timeline ops. Bind `.glb` meshes (`modelAssetKey`) and `png`/`jpg`/`jpeg`/`webp` textures (`textureAssetKey`) strictly by alphanumeric key (`[A-Za-z0-9_-]{1,64}`) mapped to a 40-char lowercase SHA-1 hash in `MotionClip.assets` (or `video_motion_write.assets`).

### 1. Camera Choreography & Shortest-Path Quaternion Rigs

- **Perspective vs. Orthographic (`camera`):**
  - `"perspective"`: use telephoto `fovDeg: 28..38` for hero product/card reveals (eliminates wide-angle edge stretch) or `44..54` for spatial fly-throughs; set tight `near` (`0.1`) and `far` (`150..500`) to maximize depth-buffer precision.
  - `"orthographic"`: set `fovDeg: 35` plus `orthoHeight: 2.2..6.0` (`0.1..1000`) for crisp isometric UI layer stacks; animate `orthoHeight` for clean orthographic push-ins.
  - Always pair `camera.position` and `camera.target` channels (`targetId: "camera"`) with subtle `rollDeg` (`-4..4` deg) during sweeping arcs, settling to `0` on hero holds.
- **Gimbal-Free `quat` (`[x, y, z, w]`) Keyframes:**
  - Parent multi-part meshes under a `kind: "group"` pivot rig (`parentId: "rig"`) and animate `property: "quat"` across integer ticks `0..10000` (`ease`: `"linear" | "ease-in" | "ease-out" | "ease-in-out" | "step"`).
  - Enforce **hemisphere sign continuity** across consecutive quaternion keyframes (`dot(prev, next) < 0` -> negate all four components of `next`) so slerp always takes the shortest `< 180` deg path:

```ts
type Quat4 = [number, number, number, number];

export function axisAngleQuat(axis: [number, number, number], deg: number): Quat4 {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const half = (deg * Math.PI) / 360;
  const s = Math.sin(half) / len;
  return [
    Number((axis[0] * s).toFixed(6)),
    Number((axis[1] * s).toFixed(6)),
    Number((axis[2] * s).toFixed(6)),
    Number(Math.cos(half).toFixed(6)),
  ];
}

export function shortestPathQuats(quats: Quat4[]): Quat4[] {
  const out: Quat4[] = [];
  for (const q of quats) {
    const prev = out[out.length - 1];
    const dot = prev ? prev[0] * q[0] + prev[1] * q[1] + prev[2] * q[2] + prev[3] * q[3] : 1;
    out.push(dot < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q);
  }
  return out;
}
```

### 2. Three-Point Warm/Cool Studio Lighting & PBR Materials

Flat ambient lighting destroys 3D readability. Author `environment: { background: "#0b0d13", exposure: 1.1, toneMapping: "aces" }` (`background: null` for transparent overlays) and a 3-role rig in `lights`:

1. **Warm Key (`directional` or `spot`):** `color: "#fff4e6"`, `intensity: 2.4..3.2`, `position: [3.2, 4.4, 4.8]`, `target: [0, 0, 0]`.
2. **Soft Sky/Ground Fill (`hemisphere` or `ambient`):** `kind: "hemisphere"`, `color: "#dbeafe"`, `groundColor: "#121624"`, `intensity: 0.45..0.7` (keeps shadow planes legible without washing out speculars).
3. **Cool or Brand Rim (`spot`):** `color: "#6ea8fe"` (or brand accent), `intensity: 3.5..5.5`, `position: [-3.8, 2.4, -3.2]`, `target: [0, 0, 0]`, `angleDeg: 38`, `penumbra: 0.7`, `distance: 20` to carve silhouette edges from dark backgrounds.

**Tuned PBR Material Presets (`materials`):**
- `metallic` (anodized chassis / chrome trim): `roughness: 0.18..0.28`, `metalness: 0.88..1.0`, `opacity: 1`.
- `glass` (frosted spatial UI card): `roughness: 0.08..0.16`, `metalness: 0.05`, `opacity: 0.76..0.88`, `doubleSided: true`.
- `glossy` (coated badge / keycap): `roughness: 0.12`, `metalness: 0.14`, `opacity: 1`, optional `emissive` + `emissiveIntensity: 0.35..2.4`.
- `standard` (satin architectural surface): `roughness: 0.44`, `metalness: 0.08`, `opacity: 1`.

### 3. Nodes, Instanced Particles, Cues, & Mixed 2D/3D Match Cuts

- **Node kinds (`nodes`):**
  - `primitive`: `shape` in `"rounded-card" | "box" | "sphere" | "torus" | "cylinder" | "plane"`, `size: [w, h, d]`.
  - `image-plane`: crisp UI screenshot in 3D depth via `textureAssetKey`, `width`, `height`.
  - `instanced-particles`: deterministic depth field (`shape: "sphere" | "box" | "plane"`, `count: 1..512`, `spread: [sx, sy, sz]`, `instanceScale > 0`, `seedOffset`).
  - `glb`: binary glTF 2.0 model (`modelAssetKey`, optional animation `clipIndex`, `clipMode: "clamp" | "loop" | "pingpong"`, `clipSpeed: 0.1..4`).
- **Closed Animatable Properties (`channels`):**
  - `camera` (`targetId: "camera"`): `position | target | fovDeg | orthoHeight | rollDeg`
  - `node`: `position | rotation | quat | scale | visible`
  - `light`: `intensity | position | color`
  - `material`: `opacity | roughness | metalness | emissiveIntensity | color`
- **Cues & Inspector Bindings:** Add `cues: [{ id, name, atTick }]` (`0..10000`) on musical accents and `paramBindings: [{ paramKey, targetKind, targetId, property }]` paired with `paramDefs` so humans can tweak colors, glow, textures, or `.glb` swaps in the Inspector.
- **Seamless 2D `.html` <-> 3D `.motion3d` Match Cuts (`<= 2` concurrent 3D clips):**
  - Keep dense typography, live cursor flows, and kinetic titles in 2D `.html` clips.
  - At a `z = 0` plane viewed from `camera.position = [0, 0, camZ]` with `target = [0, 0, 0]`, the visible world frustum height is `worldH = 2 * camZ * Math.tan((fovDeg * Math.PI) / 360)` and `worldW = worldH * (width / height)`. Match a 2D `.html` card occupying `wFrac` of canvas width by sizing your `rounded-card` / `image-plane` to `cardW = worldW * wFrac` at tick `0` with `quat: [0, 0, 0, 1]`, then orbit into 3D depth on tick `350..750`.

---

## Self-Contained Binary `.glb` Generation (glTF 2.0)

When custom beveled geometry, procedural logos, or textured meshes exceed built-in primitives, synthesize a self-contained binary `.glb` (`<= 32` MiB, `<= 200k` tris):

- **Header (12 B LE):** `magic = 0x46546C67` (`"glTF"`), `version = 2`, `totalLength`.
- **Chunk 0 (JSON):** `[chunkByteLength (u32 LE), 0x4E4F534A ("JSON"), utf8BytesPaddedWith0x20SpacesTo4Bytes]`.
- **Chunk 1 (BIN):** `[chunkByteLength (u32 LE), 0x004E4942 ("BIN\0"), binaryBuffersPaddedWith0x00To4Bytes]`.
- **Zero URIs or External Decoders:** Never emit `buffers[].uri`, `images[].uri`, or Draco/Meshopt extensions. Pack `POSITION` (`FLOAT` `VEC3` with accurate `min`/`max`), `NORMAL` (`FLOAT` `VEC3`), `TEXCOORD_0` (`FLOAT` `VEC2`), `UNSIGNED_SHORT`/`UNSIGNED_INT` indices, and any embedded PNG bytes directly into Chunk 1 `bufferViews` (`images: [{ bufferView: N, mimeType: "image/png" }]`):

```ts
export function packGlb(gltf: Record<string, unknown>, binChunks: Uint8Array[]): Buffer {
  let rawBinLen = 0;
  for (const c of binChunks) rawBinLen += c.byteLength;
  const paddedBinLen = (rawBinLen + 3) & ~3;
  const binBuf = Buffer.alloc(paddedBinLen, 0x00);
  let offset = 0;
  for (const c of binChunks) {
    Buffer.from(c.buffer, c.byteOffset, c.byteLength).copy(binBuf, offset);
    offset += c.byteLength;
  }
  const doc = { ...gltf, asset: { version: '2.0', generator: 'exec-motion3d' }, buffers: [{ byteLength: paddedBinLen }] };
  const jsonRaw = Buffer.from(JSON.stringify(doc), 'utf8');
  const paddedJsonLen = (jsonRaw.byteLength + 3) & ~3;
  const jsonBuf = Buffer.alloc(paddedJsonLen, 0x20);
  jsonRaw.copy(jsonBuf, 0);

  const totalLen = 12 + 8 + paddedJsonLen + 8 + paddedBinLen;
  const out = Buffer.allocUnsafe(totalLen);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(paddedJsonLen, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(out, 20);
  const binHeaderPos = 20 + paddedJsonLen;
  out.writeUInt32LE(paddedBinLen, binHeaderPos);
  out.writeUInt32LE(0x004e4942, binHeaderPos + 4);
  binBuf.copy(out, binHeaderPos + 8);
  return out;
}
```

### Embedded PNG Texture Descriptor Inside `.glb` JSON

When attaching a raster decal or screen capture inside a `.glb`, append the raw PNG bytes as a 4-byte-aligned slice of `binChunks` and reference its `bufferView` index (zero `uri` strings):

```json
{
  "bufferViews": [
    { "buffer": 0, "byteOffset": 0, "byteLength": 288, "target": 34962 },
    { "buffer": 0, "byteOffset": 288, "byteLength": 72, "target": 34963 },
    { "buffer": 0, "byteOffset": 360, "byteLength": 4096 }
  ],
  "images": [{ "bufferView": 2, "mimeType": "image/png" }],
  "textures": [{ "source": 0 }],
  "materials": [
    {
      "name": "ScreenSurface",
      "pbrMetallicRoughness": {
        "baseColorTexture": { "index": 0 },
        "metallicFactor": 0.1,
        "roughnessFactor": 0.22
      }
    }
  ]
}
```

### Canonical `Scene3D` v1 Blueprint

```json
{
  "version": 1,
  "rendererAbi": "motion3d-v1",
  "durationMs": 6000,
  "seed": 42,
  "environment": { "background": "#0b0d13", "exposure": 1.12, "toneMapping": "aces" },
  "camera": {
    "kind": "perspective",
    "fovDeg": 34,
    "near": 0.1,
    "far": 200,
    "position": [0, 0.2, 5.2],
    "target": [0, 0, 0],
    "up": [0, 1, 0],
    "rollDeg": 0
  },
  "lights": [
    { "id": "key", "name": "Warm Key", "kind": "directional", "color": "#fff4e6", "intensity": 2.8, "position": [3.2, 4.4, 4.8], "target": [0, 0, 0] },
    { "id": "fill", "name": "Sky Fill", "kind": "hemisphere", "color": "#dbeafe", "groundColor": "#121624", "intensity": 0.55 },
    { "id": "rim", "name": "Cool Rim", "kind": "spot", "color": "#6ea8fe", "intensity": 4.2, "position": [-3.8, 2.4, -3.2], "target": [0, 0, 0], "angleDeg": 38, "penumbra": 0.7, "distance": 20 }
  ],
  "materials": [
    { "id": "cardMat", "name": "Glass Card", "preset": "glass", "color": "#e2e8f0", "opacity": 0.84, "roughness": 0.12, "metalness": 0.06, "doubleSided": true },
    { "id": "ringMat", "name": "Accent Ring", "preset": "metallic", "color": "#ff5a1f", "opacity": 1, "roughness": 0.22, "metalness": 0.9, "emissive": "#ff5a1f", "emissiveIntensity": 0.65 }
  ],
  "nodes": [
    { "id": "rig", "name": "Hero Rig", "kind": "group", "position": [0, 0, 0], "rotation": [0, 0, 0], "quat": [0, 0, 0, 1], "scale": [1, 1, 1] },
    { "id": "card", "name": "Spatial Card", "parentId": "rig", "kind": "primitive", "shape": "rounded-card", "size": [2.4, 1.4, 0.08], "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "materialId": "cardMat" },
    { "id": "hero", "name": "Hardware Mesh", "parentId": "rig", "kind": "glb", "modelAssetKey": "heroGlb", "position": [0, 0, 0.16], "rotation": [0, 0, 0], "scale": [1, 1, 1] },
    { "id": "ring", "name": "Orbit Halo", "parentId": "rig", "kind": "primitive", "shape": "torus", "size": [1.9, 0.05, 1.9], "position": [0, 0, -0.1], "rotation": [72, 0, 0], "scale": [1, 1, 1], "materialId": "ringMat" },
    { "id": "motes", "name": "Depth Field", "kind": "instanced-particles", "shape": "sphere", "count": 128, "spread": [6, 3.5, 4], "instanceScale": 0.028, "seedOffset": 11, "position": [0, 0, -1.4], "rotation": [0, 0, 0], "scale": [1, 1, 1], "materialId": "ringMat" }
  ],
  "channels": [
    { "id": "camPos", "targetKind": "camera", "targetId": "camera", "property": "position", "keyframes": [{ "at": 0, "ease": "ease-out", "value": [0, 0, 5.2] }, { "at": 5500, "ease": "ease-in-out", "value": [1.3, 0.45, 4.2] }, { "at": 10000, "ease": "ease-out", "value": [0, 0.18, 3.9] }] },
    { "id": "rigQuat", "targetKind": "node", "targetId": "rig", "property": "quat", "keyframes": [{ "at": 0, "ease": "ease-out", "value": [0, 0, 0, 1] }, { "at": 5500, "ease": "ease-in-out", "value": [0, 0.300706, 0, 0.953717] }, { "at": 10000, "ease": "ease-out", "value": [0, -0.087156, 0, 0.996195] }] }
  ],
  "paramBindings": [{ "paramKey": "accent", "targetKind": "material", "targetId": "ringMat", "property": "color" }],
  "cues": [{ "id": "matchIn", "name": "Match Cut In", "atTick": 0 }, { "id": "drop", "name": "Beat Accent", "atTick": 5500 }],
  "audioBinding": { "clipId": "c_song_b", "mode": "amplitude", "required": false, "analyzerVersion": "peaks-v1", "smoothingFrames": 2, "gain": 1.3, "targetKind": "material", "targetId": "ringMat", "property": "emissiveIntensity", "min": 0.35, "max": 2.4 }
}
```

---

## Part 2 & Part 3 Overview (Deep Reference)

Read [`references/programmatic-audio-and-directory.md`](references/programmatic-audio-and-directory.md) for complete executable recipes covering:

1. **Multi-Song Generation & Synthesis:** Calling `video_models` + `video_generate_audio` / `video_generate` (honoring `set_by_person`), OR synthesizing multi-section stereo 44.1 kHz PCM `.wav` tracks in Node/Python (warm detuned chord pads + sub-bass intro, driving plucked arpeggio + drum groove build, riser/sub-impact SFX, ADSR envelopes, stereo width, and `Math.tanh` soft-clipping - never flat sine beeps).
2. **Phrase Slicing, Stretching, & `peaks-v1` Beat Sync:** Cutting exact bar ranges from multiple songs via `inMs`, tempo-stretching across timeline frames via `speed` (`0.25..4.0`) and `dur = Math.round(((segmentMs / speed) / 1000) * fps)`, crossfading (`overlap <= min(prev.fadeOutF, next.fadeInF)`), voice ducking (`gainDb: -14`, `duck: true`, `duckDb: -12`), and binding `audioBinding` (`mode: "amplitude"`, `analyzerVersion: "peaks-v1"`) + `cues` to exact beat frames.
3. **`.exec-motion` v2 Directory Generation & MCP Packaging:** Writing `<slug>-<8hex>.exec-motion/` (`motion-project.json` v2 with `rendererAbi: "motion3d-v1"`, `canvas.json` with `schema: 3`, `pages/001-page-1.jsonl`, and SHA-1 `media/<sha1[0..2]>/<sha1>.<ext>`) or packaging live via `video_project_package`.
