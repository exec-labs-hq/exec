import {
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  FlipHorizontal2,
  FlipVertical2,
} from "lucide-react";
import type { Editor } from "@exec-studio/core/editor";
import { selectedNodes } from "../../model/selection.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { NumberScrubField } from "./NumberScrubField.js";
import { SectionTitle } from "./SectionTitle.js";
const ALIGN = [
  ["horizontal", "min", AlignHorizontalJustifyStart],
  ["horizontal", "center", AlignHorizontalJustifyCenter],
  ["horizontal", "max", AlignHorizontalJustifyEnd],
  ["vertical", "min", AlignVerticalJustifyStart],
  ["vertical", "center", AlignVerticalJustifyCenter],
  ["vertical", "max", AlignVerticalJustifyEnd],
] as const;
/** Position: align to parent/selection, X, Y, rotation, flips. Every handler re-reads edit authority. */
export function InspectorPosition({
  editor,
  getCanEdit,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
}) {
  const ids = () => selectedNodes(editor).map((node) => node.id);
  return (
    <section className="space-y-2 border-t border-border p-3">
      <SectionTitle>Position</SectionTitle>
      <div className="flex justify-between">
        {ALIGN.map(([axis, align, Glyph]) => (
          <ChromeButton
            key={`${axis}-${align}`}
            aria-label={`Align ${axis} ${align}`}
            tooltip={`Align ${align}`}
            disabled={!getCanEdit()}
            onClick={() => {
              if (getCanEdit()) editor.alignNodes(ids(), axis, align);
            }}
          >
            <Glyph size={14} />
          </ChromeButton>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <NumberScrubField editor={editor} field="x" label="X" getCanEdit={getCanEdit} />
        <NumberScrubField editor={editor} field="y" label="Y" getCanEdit={getCanEdit} />
        <NumberScrubField
          editor={editor}
          field="rotation"
          label="Rotation"
          getCanEdit={getCanEdit}
        />
        <div className="flex">
          <ChromeButton
            aria-label="Flip horizontally"
            tooltip="Flip horizontal"
            disabled={!getCanEdit()}
            onClick={() => {
              if (getCanEdit()) editor.flipNodes(ids(), "horizontal");
            }}
          >
            <FlipHorizontal2 size={14} />
          </ChromeButton>
          <ChromeButton
            aria-label="Flip vertically"
            tooltip="Flip vertical"
            disabled={!getCanEdit()}
            onClick={() => {
              if (getCanEdit()) editor.flipNodes(ids(), "vertical");
            }}
          >
            <FlipVertical2 size={14} />
          </ChromeButton>
        </div>
      </div>
    </section>
  );
}
