import { useState } from "react";
import type { Editor } from "@exec-studio/core/editor";
import type { Effect, SceneNode } from "@exec-studio/scene-graph";
import { EFFECT_OPTIONS, newEffect } from "../../model/effects.js";
import { selectedNodes } from "../../model/selection.js";
import { switchEffectType } from "../../runtime/effect-type.js";
import { useItemPreview } from "../../runtime/useItemPreview.js";
import { EffectRow } from "./EffectRow.js";
import { SectionTitle } from "./SectionTitle.js";
/** Effects: add by type, then per effect type, color, offset, blur, spread, visibility, remove. */
export function InspectorEffects({
  editor,
  getCanEdit,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
}) {
  const nodes = selectedNodes(editor);
  if (!nodes.length) return null;
  return (
    <EffectsBody
      key={nodes.map((node) => node.id).join("\0")}
      editor={editor}
      getCanEdit={getCanEdit}
      nodes={nodes}
    />
  );
}
function EffectsBody({
  editor,
  getCanEdit,
  nodes,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
  nodes: readonly SceneNode[];
}) {
  const [picker, setPicker] = useState<number | null>(null);
  const preview = useItemPreview(editor, "effects", "Change effect", getCanEdit);
  const change = (transform: (effects: Effect[]) => Effect[], label: string) => {
    if (!getCanEdit()) return;
    editor.undo.runBatch(label, () =>
      nodes.forEach((node) =>
        editor.updateNodeWithUndo(
          node.id,
          { effects: transform(structuredClone(node.effects)) },
          label,
        ),
      ),
    );
  };
  const [lead] = nodes;
  if (!lead) return null;
  return (
    <section className="space-y-2 border-t border-border p-3">
      <header className="flex items-center justify-between">
        <SectionTitle>Effects</SectionTitle>
        <select
          aria-label="Add effect"
          value=""
          disabled={!getCanEdit()}
          onChange={(event) =>
            change(
              (list) => [...list, newEffect(event.target.value as Effect["type"])],
              "Add effect",
            )
          }
          className="h-7 rounded-sm bg-muted px-2 type-caption text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40"
        >
          <option value="" disabled>
            Add
          </option>
          {EFFECT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </header>
      {lead.effects.map((effect, index) => (
        <EffectRow
          key={index}
          effect={effect}
          index={index}
          getCanEdit={getCanEdit}
          preview={preview}
          pickerOpen={picker === index}
          onPicker={(open) => setPicker(open ? index : null)}
          change={change}
          onType={(type) => {
            preview.cancel();
            switchEffectType(editor, getCanEdit, index, type);
          }}
        />
      ))}
    </section>
  );
}
