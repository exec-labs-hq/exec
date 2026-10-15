import { useState } from "react";
import { Eye, EyeOff, Image as ImageGlyph, Link2, Minus } from "lucide-react";
import type { Editor } from "@exec-studio/core/editor";
import type { Color, Fill, SceneNode, Stroke } from "@exec-studio/scene-graph";
import { colorToCSS, colorToHex } from "@exec-studio/scene-graph/color";
import type { useColorBinding, PaintField } from "../../runtime/useColorBinding.js";
import type { useItemPreview } from "../../runtime/useItemPreview.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { CanvasColorPicker } from "./CanvasColorPicker.js";
import { ItemNumber } from "./ItemNumber.js";
import { VariableBindingPicker } from "./VariableBindingPicker.js";
export type Paint = Fill | Stroke;
export interface PaintContext {
  editor: Editor;
  getCanEdit: () => boolean;
  field: PaintField;
  title: "Fill" | "Stroke";
  nodes: readonly SceneNode[];
  color: ReturnType<typeof useItemPreview<PaintField>>;
  opacity: ReturnType<typeof useItemPreview<PaintField>>;
  weight: ReturnType<typeof useItemPreview<PaintField>>;
  binding: ReturnType<typeof useColorBinding>;
  change: (
    transform: (paints: Paint[], node: SceneNode) => Paint[],
    label: string,
  ) => void;
  remove: (index: number) => void;
}
/** One fill or stroke: swatch/picker, variable binding, opacity, visibility, remove (+ stroke weight; alignment is owned by the stroke options). */
export function PaintRow({
  ctx,
  paint,
  index,
}: {
  ctx: PaintContext;
  paint: Paint;
  index: number;
}) {
  const [picker, setPicker] = useState<"color" | "variable" | null>(null);
  const { binding, title } = ctx;
  const lower = title.toLowerCase();
  const can = ctx.getCanEdit();
  const lead = ctx.nodes[0];
  const boundId = lead ? (binding.boundId(lead, index) ?? null) : null;
  const solid = paint.type === "SOLID";
  const shownColor: Color =
    (boundId ? binding.resolve(boundId) : undefined) ?? paint.color;
  const stroke = ctx.field === "strokes" ? (paint as Stroke) : null;
  const close = () => setPicker(null);
  return (
    <div className="relative space-y-1 rounded-sm bg-muted px-1 py-1">
      <div className="flex h-6 items-center gap-1">
        {paint.type === "IMAGE" ? (
          <span
            role="img"
            aria-label={`${title} ${index + 1} is an image`}
            className="grid size-4 shrink-0 place-items-center rounded-compact-control border border-border text-muted-foreground"
          >
            <ImageGlyph size={10} />
          </span>
        ) : (
          <button
            type="button"
            title="Color"
            aria-label={`Edit ${lower} ${index + 1} color`}
            disabled={!can || !solid || !!boundId}
            onClick={() => setPicker(picker === "color" ? null : "color")}
            className="interactive-surface size-4 shrink-0 rounded-compact-control border border-border disabled:opacity-60"
            style={{ background: colorToCSS(shownColor) }}
          />
        )}
        <span className="min-w-0 flex-1 truncate type-caption text-foreground">
          {boundId
            ? binding.name(boundId)
            : solid
              ? colorToHex(paint.color)
              : paint.type.toLowerCase().replaceAll("_", " ")}
        </span>
        <ItemNumber
          label={`${title} ${index + 1} opacity`}
          value={Math.round(paint.opacity * 100)}
          max={100}
          getCanEdit={ctx.getCanEdit}
          onPreview={(value) => ctx.opacity.apply(index, () => ({ opacity: value / 100 }))}
          onCommit={ctx.opacity.commit}
          onCancel={ctx.opacity.cancel}
        />
        {solid && binding.bindable(ctx.nodes, index) && (
          <ChromeButton
            size="compact"
            tooltip="Variable"
            aria-label={`Bind ${lower} ${index + 1} to a variable`}
            disabled={!can}
            onClick={() => setPicker(picker === "variable" ? null : "variable")}
          >
            <Link2 size={12} />
          </ChromeButton>
        )}
        <ChromeButton
          size="compact"
          tooltip={paint.visible ? "Hide" : "Show"}
          aria-label={`${paint.visible ? "Hide" : "Show"} ${lower} ${index + 1}`}
          disabled={!can}
          onClick={() =>
            ctx.change(
              (list) =>
                list.map((entry, at) =>
                  at === index ? { ...entry, visible: !entry.visible } : entry,
                ),
              `Toggle ${lower}`,
            )
          }
        >
          {paint.visible ? <Eye size={12} /> : <EyeOff size={12} />}
        </ChromeButton>
        <ChromeButton
          size="compact"
          tooltip="Remove"
          aria-label={`Remove ${lower} ${index + 1}`}
          disabled={!can}
          onClick={() => ctx.remove(index)}
        >
          <Minus size={12} />
        </ChromeButton>
      </div>
      {stroke && (
        <div className="flex items-center gap-2 px-1 type-caption text-muted-foreground">
          <span aria-hidden="true">Weight</span>
          <ItemNumber
            label={`Stroke ${index + 1} weight`}
            value={stroke.weight}
            min={0.1}
            getCanEdit={ctx.getCanEdit}
            onPreview={(value) => ctx.weight.apply(index, () => ({ weight: value }))}
            onCommit={ctx.weight.commit}
            onCancel={ctx.weight.cancel}
          />
        </div>
      )}
      {picker === "color" && (
        <CanvasColorPicker
          color={paint.color}
          onChange={(next) => ctx.color.apply(index, () => ({ color: next }))}
          onCancel={() => {
            ctx.color.cancel();
            close();
          }}
          onInvalid={ctx.color.cancel}
          onCommit={() => {
            ctx.color.commit();
            close();
          }}
        />
      )}
      {picker === "variable" && (
        <VariableBindingPicker
          variables={binding.variables()}
          collectionName={binding.collectionName}
          resolve={(id) => binding.resolve(id) ?? undefined}
          selectedId={boundId}
          disabled={!can}
          onSelect={(id) => binding.bind(ctx.nodes, index, id) && close()}
          onDetach={() => binding.detach(ctx.nodes, index) && close()}
          onCreate={(name) => binding.create(ctx.nodes, index, name, paint.color) && close()}
          onClose={close}
        />
      )}
    </div>
  );
}
