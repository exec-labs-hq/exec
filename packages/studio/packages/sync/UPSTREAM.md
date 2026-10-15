# Sync source provenance

Source: https://github.com/open-pencil/open-pencil
Commit: `1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c`
License: MIT, retained in ../../LICENSE-OPENPENCIL.

Eight source files were copied byte-identically into this package's temporary
`upstream/` directory before adaptation. `provenance.json` records their original
SHA-256 digests. The temporary copies were removed after the ports were recorded.

| Upstream source under src/app/collab | Exec source | Adaptation |
|---|---|---|
| node-codec.ts | src/codec.ts | Package namespace and local imports only |
| shared-tree/fields.ts | src/shared-tree/fields.ts | Package namespace only |
| shared-tree/migration.ts | src/shared-tree/migration.ts | Package namespace and local imports only |
| shared-tree/sync.ts | src/shared-tree/{sync,placement}.ts | Split at placement/projection function boundaries; implementation unchanged |
| tree/layer-tree.ts | src/tree/layer-tree.ts | Local imports only |
| tree/entries.ts | src/tree/entries.ts | Unchanged |
| yjs-sync.ts | src/{graph-events,graph-sync}.ts | EditorStore replaced by structural Editor port; explicit origin capture; local table synchronization; initial projection factored at the existing event boundary; remote imported-state guard; inline image bytes omitted because Exec stores immutable media files |
| types.ts | not shipped | Upstream rooms, peers, transport, and presence contracts are outside Canvas v1 |

Exec-owned modules add ProjectDoc sections, independent graph id sessions,
actor/run/client undo filters, the structural UndoPort adapter, and bounded
30-second leases. The copied tree resolution, move counters, fractional keys,
source metadata codec, and binary geometry normalization are preserved.

The three existing engine files changed for the contracted undo seam are:
scene-graph/src/undo.ts (public structural type), core/src/editor/types.ts
(optional injection and context type), and core/src/editor/create.ts (default
UndoManager when no injection is supplied). Engine behavior is otherwise unchanged.

Codec adaptation: instanceOverrides uses the pinned engine's existing
serializeInstanceOverrideState/deserializeInstanceOverrideState helpers at the
Yjs boundary. The runtime Map representation is restored only in SceneGraph;
the shared value is plain data, preserving entries and undefined overrides.
This verified correction is guarded by the binding and project regression tests.

Fresh-import binding adaptation (contracts 14.2.8 and 14.2.18): the initial-only
`reuseImportedGraph` opt-in now forwards `reuseImportedFields` to the copied
application boundary. It omits only the redundant own-field decode/update loop
for the exact synchronously imported graph. Legacy migration, imported-state
suppression, shared-tree projection and move clock, table initialization and page
repair remain in their original sequence. Default binding, empty initialization
and all later remote applications retain the complete own-field path. The pinned
source and original digests remain unchanged; byte-identical current ports were
retained before this narrow recorded adaptation.
