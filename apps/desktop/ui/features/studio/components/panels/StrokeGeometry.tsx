import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
import { isStrokeCapValue } from "@exec-studio/input/controls/stroke/geometry";
import { CAP_OPTIONS, JOIN_OPTIONS } from "../../model/stroke-options.js";
import { shared } from "../../model/selection.js";
import { geometryActions } from "../../runtime/stroke-edits.js";
import { useMiterScrub } from "../../runtime/useMiterScrub.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { ItemNumber } from "./ItemNumber.js";
/** Cap, join and miter limit. Miter scrubbing holds its own frozen targets (see useMiterScrub). */
export function StrokeGeometry({
  editor,
  nodes,
  getCanEdit,
}: {
  editor: Editor;
  nodes: readonly SceneNode[];
  getCanEdit: () => boolean;
}) {
  const scrub = useMiterScrub(editor, getCanEdit);
  const can = getCanEdit();
  // A vertex cap that differs from the node cap means the path shows more than one ending: report mixed.
  const mixedCap = nodes.some((node) =>
    node.vectorNetwork?.vertices.some(
      (vertex) => vertex.strokeCap && vertex.strokeCap !== node.strokeCap,
    ),
  );
  const cap = mixedCap ? null : shared(nodes, (node) => node.strokeCap);
  const join = shared(nodes, (node) => node.strokeJoin);
  const miter = shared(nodes, (node) => node.strokeMiterLimit);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <InspectorSelect
        label="Stroke cap"
        value={cap ?? ""}
        mixed={cap === null}
        disabled={!can}
        options={CAP_OPTIONS}
        onChange={(value) => {
          if (isStrokeCapValue(value)) geometryActions(editor, getCanEdit)?.setCap(value);
        }}
      />
      <InspectorSelect
        label="Stroke join"
        value={join ?? ""}
        mixed={join === null}
        disabled={!can}
        options={JOIN_OPTIONS}
        onChange={(value) => geometryActions(editor, getCanEdit)?.setJoin(value)}
      />
      <ItemNumber
        label="Miter limit"
        value={miter ?? 4}
        min={1}
        getCanEdit={getCanEdit}
        onPreview={scrub.preview}
        onCommit={scrub.commit}
        onCancel={scrub.cancel}
      />
    </div>
  );
}
