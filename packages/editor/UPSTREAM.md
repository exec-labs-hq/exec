# Exec Video Upstream Provenance

Pinned upstream browser runtimes vendored locally so Exec never depends on a CDN
(rules R6 and R11, decision D9). Copied files keep their original headers verbatim.
Rows are appended as additional upstream code or fonts are copied in later slices.

## Upstream Packages

- `@hyperframes/core@0.9.46`
  - Repository: `https://github.com/heygen-com/hyperframes` (`packages/core`)
  - License: Apache-2.0 ([`licenses/Apache-2.0-Hyperframes.txt`](licenses/Apache-2.0-Hyperframes.txt)); minified runtime bundle `dist/hyperframe.runtime.iife.js` also inlines `postcss@8.5.33` (MIT, [`licenses/MIT-PostCSS.txt`](licenses/MIT-PostCSS.txt)) and `@chenglou/pretext@0.0.5` (MIT, [`licenses/MIT-Pretext.txt`](licenses/MIT-Pretext.txt))
  - Published npm integrity (gitHead not published in tarball): `sha512-Ur4GhGMPy7Zstij94FQAtxRIFSV7N5zpdqVMv+E7fq0Dcb8Te2Y9X9SMf5OzaSv4MmH2wdoVtC+NxpXVRf51lA==`
- `@hyperframes/player@0.9.46`
  - Repository: `https://github.com/heygen-com/hyperframes` (`packages/player`)
  - License: Apache-2.0 ([`licenses/Apache-2.0-Hyperframes.txt`](licenses/Apache-2.0-Hyperframes.txt))
  - Published npm integrity (gitHead not published in tarball): `sha512-R2p6ihGE6pfwrI+k4ajJBwkFkgm7gCZVY2BE6el3Zp/KbVqiJ2ElE5ZSSsJD1aL0VDfj8zXSGjQEDKyzI2dymw==`
- `gsap@3.15.0`
  - Repository: `https://github.com/greensock/GSAP`
  - License: Standard 'no charge' license (`https://gsap.com/standard-license.`, documented in [`licenses/GSAP-Standard-No-Charge-Notice.txt`](licenses/GSAP-Standard-No-Charge-Notice.txt)). Caveat: not an OSI open-source license; commercial SaaS / paid-subscription deployments where end users pay fees for access, or competing visual animation-builder tools, are subject to GreenSock's Standard License commercial restrictions and must verify compliance at `https://gsap.com/standard-license`.
  - Published npm integrity (gitHead not published in tarball): `sha512-dMW4CWBTUK1AEEDeZc1g4xpPGIrSf9fJF960qbTZmN/QwZIWY5wgliS6JWl9/25fpTGJrMRtSjGtOmPnfjZB+A==`

## Vendored Files

| Our Path | Source Path | Source Version / Commit | SHA-256 | What Changed |
| --- | --- | --- | --- | --- |
| `vendor/hf-runtime.iife.js` | `@hyperframes/core/dist/hyperframe.runtime.iife.js` | `0.9.46` (npm release; gitHead omitted by publisher) | `e5702a93408abbbca0bf52f923c5ef015eb627607f4966a67189611d3ae6e732` | None - copied verbatim from `@hyperframes/core@0.9.46` (bundled MIT notices preserved in `licenses/MIT-PostCSS.txt` and `licenses/MIT-Pretext.txt`). |
| `vendor/gsap.min.js` | `gsap/dist/gsap.min.js` | `3.15.0` (npm release; gitHead omitted by publisher) | `92bb9a96476f983d212a2bc4f54c889039c1696dd4461d40a736860938570fbb` | None - copied verbatim from `gsap@3.15.0`, original GreenSock license header intact (see `licenses/GSAP-Standard-No-Charge-Notice.txt`). |
| `vendor/player.js` | `@hyperframes/player/dist/hyperframes-player.global.js` | `0.9.46` (npm release; gitHead omitted by publisher) | `87f2ea5ee1cbbed3e967c440ae117e828f07b819c23c7b300c59736dd00c6828` | None - copied verbatim from `@hyperframes/player@0.9.46` (`exports["."].script` self-contained global bundle; `dist/hyperframes-player.js` requires a sibling chunk file). |
| `vendor/exec-kit.iife.js` | `packages/editor/src/motion/kit` | `0.0.1` (Exec original) | `68470fc04d13e33b8e81d3420201633cbe572f8382225f728a39d91cba486102` | Built deterministically by `scripts/vendor.mjs` from `packages/editor/src/motion/kit/{core-js,timeline-js,uidemo-js}.ts` (original Exec code, not copied). |

## Bundled Transitive Runtime Notices (`vendor/hf-runtime.iife.js`)

- `postcss@8.5.33` - Copyright 2013 Andrey Sitnik `<andrey@sitnik.es>`, MIT License ([`licenses/MIT-PostCSS.txt`](licenses/MIT-PostCSS.txt)).
- `@chenglou/pretext@0.0.5` - Copyright (c) 2026 Pretext contributors, MIT License ([`licenses/MIT-Pretext.txt`](licenses/MIT-Pretext.txt)).

## Adapted Compiler Sources

| Our Path | Source Path | Source Version / Commit | What Changed |
| --- | --- | --- | --- |
| `src/compile/selector-id-tokens.ts` | `packages/core/src/compiler/selectorIdTokens.ts` | `0.9.46` / `f5873b80892274cb4cfc063f680bbe539c396baf` | Preserved CSS Syntax Level 3 identifier decoder, `escapeCssIdentifier`, `escapeCssAttributeValue`, and `replaceSelectorIdTokens`; omitted unused attribute-predicate parser helpers to stay under 200 lines; normalized punctuation to ASCII `-`. |
| `src/compile/scoping.ts` | `packages/core/src/compiler/{htmlDocument,compositionScoping,svgIdNamespacing,inlineSubCompositions}.ts` | `0.9.46` / `f5873b80892274cb4cfc063f680bbe539c396baf` | Adapted `escapeInlineScriptSource`, `jsonScriptLiteral`, `buildVariablesByCompScript`, `scopeCssToComposition`, `URL_HASH_REF_RE` SVG/element id namespacing, and in-memory sub-composition fragment inlining without Node, PostCSS, or linkedom dependencies (`exec-video` pure-TS contract). |
| `apps/desktop/ui/features/studio/timeline/model/drop-insert.ts` | `packages/studio/src/utils/{timelineDropTrackInsert,timelineAssetDrop}.ts`, `packages/studio/src/player/components/timelineDropIndicator.ts` | `0.9.46` / `f5873b80892274cb4cfc063f680bbe539c396baf` | Adapted row vs gutter track-insert geometry (`resolveRowDrop`, `planDropTrackInsert`, `buildTimelineFileDropPlacements`, `resolveTimelineDropIndicator`) to integer-frame `Timeline` tracks/clips and atomic `TimelineEditOp[]` batches (`<100` lines). |
| `src/compile/caption-words.ts` | `packages/studio/src/captions/{parser,store}.ts` | `0.9.46` / `f5873b80892274cb4cfc063f680bbe539c396baf` | Adapted pure word-per-group phrase chunking (`buildCaptionModel` default 5 words per group) and pure split, merge, delete, and timing nudge semantics onto `CaptionWord` (`{ ms, dur, text }`) with zero Zustand or DOM dependencies. |

## Motion showcase blocks

Interface Showcase, Flight Path, Glass Shard Title and Aurora Curtain adapt [HeyGen Hyperframes registry blocks](https://github.com/heygen-com/hyperframes/tree/070b964d7b8cd844a893f0abbe8e0b7f1ac6d879/registry/blocks) as distributed in OpenMotion's showcase at `1d5a15875969f6bd0b5f7e595fd34402e0333f33`. See the [Apache-2.0 license](licenses/Apache-2.0-Hyperframes.txt).

- Interface Showcase (`app-showcase`) retains the ring, staggered activity bars, chart reveal, and final pulse with new dashboard artwork, copy, and editable metrics.
- Flight Path (`nyc-paris-flight`) adapts the map entrance, pin timing, layered route draw, and arrival beat. It uses a new schematic vector map and no source basemap or soundtrack.
- Glass Shard Title (`glass-shard-title`) retains the seeded assembly and flight timing, with native CSS glass panels replacing the WebGL geometry.
- Aurora Curtain (`aurora`) retains the layer weighting, phase offsets, and palette. It rebuilds the curtain in SVG with editable color, speed, and detail.

All four use the existing Exec timeline runtime and expose parameters through the Motion Blocks inspector.
