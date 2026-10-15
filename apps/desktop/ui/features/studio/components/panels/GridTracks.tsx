import { Minus, Plus } from "lucide-react";
import type { Editor } from "@exec-studio/core/editor";
import type { GridTrack, SceneNode } from "@exec-studio/scene-graph";
import { createGridTrackActions, trackLabel } from "@exec-studio/input/controls/layout/grid-tracks";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { CommitNumber } from "./CommitNumber.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { SectionTitle } from "./SectionTitle.js";
type Prop = "gridTemplateColumns" | "gridTemplateRows";
const SIZING = [
  { value: "FR", label: "Fraction" },
  { value: "FIXED", label: "Fixed" },
  { value: "AUTO", label: "Auto" },
] as const;
/**
 * Column and row tracks of ONE grid frame. Each edit re-reads the node and its track from the graph,
 * checks the edit authority synchronously, then calls the approved copied track actions (one undo step).
 */
export function GridTracks({
  editor,
  node,
  getCanEdit,
}: {
  editor: Editor;
  node: SceneNode;
  getCanEdit: () => boolean;
}) {
  const current = (prop: Prop, index?: number) => {
    if (!getCanEdit()) return null;
    const live = editor.graph.getNode(node.id);
    if (!live || (index !== undefined && !live[prop][index])) return null;
    return createGridTrackActions(editor, { value: live });
  };
  const can = getCanEdit();
  const section = (prop: Prop, title: string) => (
    <div key={prop} className="space-y-1">
      <div className="flex items-center justify-between">
        <SectionTitle>{title}</SectionTitle>
        <ChromeButton
          size="compact"
          tooltip="Add"
          aria-label={`Add ${title.toLowerCase().slice(0, -1)} track`}
          disabled={!can}
          onClick={() => current(prop)?.addTrack(prop)}
        >
          <Plus size={12} />
        </ChromeButton>
      </div>
      {node[prop].map((track: GridTrack, index: number) => {
        const name = `${title.slice(0, -1)} ${index + 1}`;
        return (
          <div key={index} className="flex items-center gap-1">
            <InspectorSelect
              label={`${name} sizing`}
              value={track.sizing}
              disabled={!can}
              options={SIZING}
              onChange={(sizing) => current(prop, index)?.updateGridTrack(prop, index, { sizing })}
            />
            {track.sizing !== "AUTO" && (
              <CommitNumber
                label={`${name} size`}
                value={track.value}
                min={0}
                getCanEdit={getCanEdit}
                onCommit={(value) => current(prop, index)?.updateGridTrack(prop, index, { value })}
              />
            )}
            <span className="min-w-0 flex-1 truncate type-caption text-muted-foreground">
              {trackLabel(track)}
            </span>
            <ChromeButton
              size="compact"
              tooltip="Remove"
              aria-label={`Remove ${name}`}
              disabled={!can}
              onClick={() => current(prop, index)?.removeTrack(prop, index)}
            >
              <Minus size={12} />
            </ChromeButton>
          </div>
        );
      })}
    </div>
  );
  return (
    <div className="space-y-2">
      {section("gridTemplateColumns", "Columns")}
      {section("gridTemplateRows", "Rows")}
    </div>
  );
}
