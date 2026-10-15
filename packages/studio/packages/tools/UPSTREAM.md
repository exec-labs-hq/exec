# Tools provenance

Pinned OpenPencil commit: `1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c` (MIT).
`provenance.json` records the original SHA-256 before adaptation.

`src/realm-services.ts` was copied byte-for-byte from
`packages/core/src/design-jsx/renderer.ts`, then only imports, the default icon
provider, and the layout callback were adapted. Node and SVG creation remain
upstream. The realm callback defers Yoga layout to the isolated host candidate.
Other tool implementations are imported from the pinned fork and are not retyped.

Exec's `adapters/` wraps the copied ToolDefs and Figma accessors for contracted
text-style, paint, sequential node-update and variable commands. Their strict
schemas validate UTF-8 bounds, finite numeric values and nested shapes before
dispatch. Copied `tryParseColor`, text/paint setters and variable algorithms are
reused. The realm codec elides upstream defaults and serializes/deserializes
instance overrides with the copied helpers, preserving explicit undefined values.
