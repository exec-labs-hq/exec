# Programmatic Multi-Song Audio, Beat Sync, & `.exec-motion` v2 Directory Reference

Companion reference for [`../SKILL.md`](../SKILL.md). Follow these exact specifications when generating or synthesizing multi-section soundtracks, slicing/stretching audio across timeline frames, binding `peaks-v1` audio reactivity, and writing human-editable `.exec-motion` v2 folders.

---

## 1. Paid Model Generation vs. Programmatic Multi-Song Synthesis

- **Live Paid Generation (`video_*` MCP):**
  1. Call `video_models {"canvas":"<canvas>","kind":"music"}` (and `"voice"` / `"sfx"`). Respect `current.model` and NEVER override keys in `current.set_by_person`.
  2. Generate distinct musical sections or SFX stems with `video_generate` (returns asset hash for precise multi-cut placement) or `video_generate_audio` (places a pending clip immediately), then wait via `video_generation_status {"canvas":"<canvas>","generation":"<id>","wait_s":25}`.
- **Pure Programmatic Multi-Song PCM/WAV Synthesis (Node.js / Python):**
  When building offline `.exec-motion` v2 packages in a repo/CLI session or when deterministic zero-cost stems are requested, synthesize 44.1 kHz 16-bit stereo RIFF `.wav` files with **real musical arrangement** - polyphonic chord voicings, ADSR envelopes, filtered sub-bass, plucked arpeggios, drum transients, risers, stereo detune, and `Math.tanh` soft-clipping. NEVER emit flat single-frequency test sine beeps.

### Complete Node.js Multi-Stem Stereo WAV Synthesizer

```ts
import { createHash } from 'node:crypto';

const SR = 44_100;
const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const adsr = (t: number, dur: number, a: number, d: number, s: number, r: number) => {
  if (t < 0 || t >= dur) return 0;
  if (t < a) return t / Math.max(a, 1e-4);
  if (t < a + d) return 1 - (1 - s) * ((t - a) / Math.max(d, 1e-4));
  if (t < dur - r) return s;
  return s * Math.max(0, (dur - t) / Math.max(r, 1e-4));
};

export function encodeStereoWav(left: Float32Array, right: Float32Array): Buffer {
  const frames = left.length;
  const dataBytes = frames * 4;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataBytes, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) {
    const l = Math.round(Math.tanh(left[i] * 1.15) * 0.84 * 32767);
    const r = Math.round(Math.tanh(right[i] * 1.15) * 0.84 * 32767);
    buf.writeInt16LE(l, 44 + i * 4);
    buf.writeInt16LE(r, 46 + i * 4);
  }
  return buf;
}

/** Song A (92 BPM): warm detuned Maj9/m9 atmospheric pad + sub-bass pulse. */
export function synthSongAAtmosphere(seconds = 12, bpm = 92): Buffer {
  const n = Math.floor(seconds * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const barSec = (60 / bpm) * 4;
  const chords = [[53, 57, 60, 64, 67], [50, 53, 57, 60, 64], [46, 50, 53, 57, 60], [48, 52, 55, 59, 62]];
  let lpL = 0, lpR = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const barIdx = Math.floor(t / barSec);
    const tBar = t - barIdx * barSec;
    const notes = chords[barIdx % chords.length];
    const env = adsr(tBar, barSec, 0.35, 0.6, 0.78, 0.45);
    let padL = 0, padR = 0;
    for (let k = 0; k < notes.length; k++) {
      const f = midiHz(notes[k]);
      padL += Math.sin(2 * Math.PI * f * 0.997 * t + k) + 0.35 * Math.sin(4 * Math.PI * f * t);
      padR += Math.sin(2 * Math.PI * f * 1.003 * t + k * 1.3) + 0.35 * Math.sin(4 * Math.PI * f * 1.002 * t);
    }
    const subF = midiHz(notes[0] - 12);
    const sub = (Math.sin(2 * Math.PI * subF * t) + 0.25 * Math.sin(4 * Math.PI * subF * t)) * adsr(tBar, barSec, 0.08, 0.4, 0.7, 0.25);
    lpL += 0.08 * (padL * 0.14 * env - lpL);
    lpR += 0.08 * (padR * 0.14 * env - lpR);
    L[i] = lpL + sub * 0.34;
    R[i] = lpR + sub * 0.34;
  }
  return encodeStereoWav(L, R);
}

/** Song B (120 BPM): driving 16th-note stereo arpeggio + pitch-swept kick + crisp hats + riser/impact. */
export function synthSongBDrivingBuild(seconds = 16, bpm = 120): Buffer {
  const n = Math.floor(seconds * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const beatSec = 60 / bpm, stepSec = beatSec / 4;
  const arp = [62, 65, 69, 72, 74, 72, 69, 65, 60, 64, 67, 72, 76, 72, 67, 64];
  let seed = 0x12345678;
  const nextNoise = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 0x80000000 - 1; };
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const step = Math.floor(t / stepSec), tStep = t - step * stepSec;
    const beat = Math.floor(t / beatSec), tBeat = t - beat * beatSec;
    const fArp = midiHz(arp[step % arp.length]);
    const pluckEnv = adsr(tStep, stepSec, 0.004, 0.07, 0.18, 0.03);
    const pluck = (Math.sin(2 * Math.PI * fArp * t) + 0.45 * Math.sin(6 * Math.PI * fArp * t) * Math.exp(-tStep * 28)) * pluckEnv * 0.32;
    const pan = 0.5 + 0.35 * Math.sin(step * 0.9);
    const kick = Math.sin(2 * Math.PI * (46 * tBeat + 2.4 * (1 - Math.exp(-tBeat * 38)))) * Math.exp(-tBeat * 9.5) * 0.62;
    const hat = step % 2 === 1 ? nextNoise() * Math.exp(-tStep * 55) * 0.14 : 0;
    const riser = t > 6 && t < 8 ? Math.sin(2 * Math.PI * (220 + 260 * Math.pow((t - 6) / 2, 2)) * t) * ((t - 6) / 2) * 0.22 : 0;
    L[i] = kick + hat * 0.85 + pluck * (1 - pan) + riser;
    R[i] = kick + hat * 1.15 + pluck * pan + riser;
  }
  return encodeStereoWav(L, R);
}
```

*(In Python, use the standard library `wave` + `struct.pack('<hh', ...)` + `math.tanh` with the exact same harmonic equations.)*

---

## 2. Cutting Multi-Song Segments, Stretching, & `peaks-v1` Beat Sync

Combine contrasting sections of multiple songs onto the timeline without destructive audio re-encoding:

1. **Slice exact bars with `inMs`:**
   - Source bar timestamp: `inMs = Math.round((startBar * beatsPerBar * 60_000) / sourceBpm)`.
   - Example: skipping a 2-bar count-in on a `92` BPM 4/4 track sets `inMs = Math.round((2 * 4 * 60_000) / 92) = 5217`.
2. **Stretch / pace across timeline frames (`speed` in `0.25..4.0`, `dur`):**
   - To conform a clip from `sourceBpm` to `targetBpm`, set `speed = Number((targetBpm / sourceBpm).toFixed(4))`.
   - Timeline frame duration for a `segmentMs` slice at `speed` and project `fps`:
     `dur = Math.round(((segmentMs / speed) / 1000) * fps)`.
3. **Crossfades, Gain, & Ducking:**
   - Two audio clips on the **same** track may overlap by `X` frames only when `X <= Math.min(prev.fadeOutF, next.fadeInF)` (for example `fadeOutF: 18` on Song A and `fadeInF: 18` on Song B starting `12` frames before Song A ends).
   - Solo soundtrack: `track_set` `gainDb: -4` (`0..-6` dB), ending with a 1 s fade (`fadeOutF: fps`).
   - Under voiceover: `track_set` `gainDb: -14`, `duck: true`, `duckDb: -12` (150 ms attack / 400 ms release).
4. **Beat-Frame & `Scene3D` Cue / `audioBinding` Alignment:**
   - Exact timeline frame of source timestamp `beatMs` (`>= inMs`) inside an audio clip placed at `clipStartF`:
     `beatFrame = clipStartF + Math.round((((beatMs - inMs) / speed) / 1000) * fps)`
   - Normalized `Scene3D` tick (`0..10000`) for `beatFrame` inside a `.motion3d` clip at `[motionStartF, motionStartF + motionDurF]`:
     `atTick = Math.max(0, Math.min(10_000, Math.round(((beatFrame - motionStartF) / motionDurF) * 10_000)))`
   - Place `cues: [{ id: "beat_drop", name: "Build Drop", atTick }]` at major downbeats and attach deterministic `peaks-v1` reactivity:

```json
{
  "audioBinding": {
    "clipId": "c_song_b",
    "mode": "amplitude",
    "required": false,
    "analyzerVersion": "peaks-v1",
    "smoothingFrames": 2,
    "gain": 1.35,
    "targetKind": "material",
    "targetId": "rimMat",
    "property": "emissiveIntensity",
    "min": 0.35,
    "max": 2.6
  }
}
```
*(Supported `audioBinding.property` values: `"scaleUniform" | "emissiveIntensity" | "intensity" | "fovDelta" | "positionY"`. Keep `required: false` so muting or swapping music never blocks playback.)*

---

## 3. Programmatic `.exec-motion` v2 Directory Generation

An Editor motion package is a self-contained folder named `<slug>-<8hex>.exec-motion/` (e.g. `spatial-launch-9a4f12c0.exec-motion/`). Any user can open it directly via **Import motion** in Exec with full timeline, keyframe, parameter, and 3D Inspector editability.

### Exact Directory Layout

```text
<slug>-<8hex>.exec-motion/
├── motion-project.json         # v2 marker when any .motion3d clip exists (v1 if 2D-only)
├── canvas.json                 # schema: 3 when any .motion3d clip exists (schema: 1 if 2D-only)
├── pages/
│   └── 001-page-1.jsonl        # {"id":"0:1","name":"Page 1","t":"page"}\n
└── media/
    └── <sha1[0..2]>/
        └── <sha1>.<ext>        # Content-addressed .motion3d, .html, .glb, .wav/.mp3, .png
```

- **`motion-project.json`:**
  - With `>= 1` `.motion3d` clip: `{ "format": "exec-motion", "version": 2, "rendererAbi": "motion3d-v1" }\n`
  - 2D-only: `{ "format": "exec-motion", "version": 1 }\n`
- **`canvas.json` invariants:**
  - `schema`: `3` when any `.motion3d` clip exists (`1` when 2D-only).
  - `id`: `"cp_<uuid>"`, `engine`: `"exec-studio@1"`, `root`: `"0:0"`, `pages`: `[{ "id": "0:1", "name": "Page 1", "file": "pages/001-page-1.jsonl" }]`.
  - `media` array (sorted lexicographically by `hash`): register ONLY shelf media (`audio` / `image` / `video`, e.g. `.wav`, `.mp3`, `.png`). Audio entries MUST omit `width`/`height` and include `kind: "audio"`, `mime`, `bytes`, `source: "generated" | "imported"`, `durationMs`, `hasAudio: true`. Image/video entries MUST include `width >= 1` and `height >= 1`.
  - Unregistered content-addressed blobs (`.motion3d`, `.html`, `.glb`, `.woff2`) are written to `media/<sha1[0..2]>/<sha1>.<ext>` and referenced via `MotionClip.source` (`{ hash, ext: "motion3d", bytes }`) and `MotionClip.assets` (`{ heroGlb: { hash, ext: "glb", bytes } }`). Every `bytes` field MUST match the exact file byte length on disk.

### Node.js `.exec-motion` v2 Package Writer

```ts
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface StoredBlob { hash: string; ext: string; bytes: number; relPath: string }

export function writeContentBlob(pkgDir: string, bytes: Buffer | Uint8Array, ext: string): StoredBlob {
  const hash = createHash('sha1').update(bytes).digest('hex');
  const sub = join(pkgDir, 'media', hash.slice(0, 2));
  mkdirSync(sub, { recursive: true });
  const relPath = `media/${hash.slice(0, 2)}/${hash}.${ext}`;
  writeFileSync(join(pkgDir, relPath), bytes);
  return { hash, ext, bytes: bytes.byteLength, relPath };
}

export function writeExecMotionV2(opts: {
  outRoot: string;
  slug: string;
  title: string;
  has3D: boolean;
  mediaRecords: Array<Record<string, unknown> & { hash: string }>;
  timeline: { settings: Record<string, unknown>; tracks: unknown[]; clips: unknown[] };
}): string {
  const uid = randomUUID();
  const folderName = `${opts.slug}-${uid.replace(/-/g, '').slice(0, 8)}.exec-motion`;
  const dir = join(opts.outRoot, folderName);
  mkdirSync(join(dir, 'pages'), { recursive: true });

  const marker = opts.has3D
    ? { format: 'exec-motion', version: 2, rendererAbi: 'motion3d-v1' }
    : { format: 'exec-motion', version: 1 };
  writeFileSync(join(dir, 'motion-project.json'), `${JSON.stringify(marker)}\n`);
  writeFileSync(join(dir, 'pages', '001-page-1.jsonl'), '{"id":"0:1","name":"Page 1","t":"page"}\n');

  const sortedMedia = [...opts.mediaRecords].sort((a, b) => a.hash.localeCompare(b.hash));
  const manifest = {
    schema: opts.has3D ? 3 : 1,
    id: `cp_${uid}`,
    title: opts.title,
    createdAt: new Date().toISOString(),
    engine: 'exec-studio@1',
    root: '0:0',
    pages: [{ id: '0:1', name: 'Page 1', file: 'pages/001-page-1.jsonl' }],
    variables: { collections: [], variables: [] },
    settings: {},
    media: sortedMedia,
    timeline: opts.timeline,
  };
  writeFileSync(join(dir, 'canvas.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}
```

*(Write all blobs with `writeContentBlob(dir, ...)` into the returned `dir` or stage blobs first and copy them into `media/<sha1[0..2]>/` so every `source` and `media` hash resolves cleanly on import.)*

---

## 4. End-to-End Live MCP Workflow (`video_*`)

When operating inside an Exec chat with `video_*` tools:
1. `video_open {"create":{"title":"Orbit Launch"}}` -> hold returned `canvas` id.
2. Generate or inspect soundtrack assets (`video_models` -> `video_generate` / `video_generate_audio` -> `video_generation_status`).
3. `video_timeline_edit` -> set `settings` (`width`, `height`, `fps`), add `motion` + `music` (+ `voice`/`sfx`) tracks, and place sliced/stretched audio clips (`inMs`, `dur`, `speed`, `fadeInF`, `fadeOutF`, `gainDb`, `duck`).
4. `video_motion_write` -> write 2D `.html` hook cards and 3D `scene3d` clips (`assets`, `cues`, `audioBinding` pointing to the placed audio `clipId`).
5. `video_motion_check` on each motion clip -> `video_timeline_verify` -> `video_timeline_look` (`<= 6` timestamps spanning match cuts and beat drops). Fix all error findings.
6. When asked for an offline editable folder, call `video_project_package {"canvas":"<canvas>"}` and report `folderName`.
