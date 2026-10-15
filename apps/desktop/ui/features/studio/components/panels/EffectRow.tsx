import { Eye, EyeOff, Minus } from "lucide-react";
import type { Effect } from "@exec-studio/scene-graph";
import { colorToCSS } from "@exec-studio/scene-graph/color";
import { EFFECT_OPTIONS, effectLabel, isShadow } from "../../model/effects.js";
import type { useItemPreview } from "../../runtime/useItemPreview.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { CanvasColorPicker } from "./CanvasColorPicker.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { ItemNumber } from "./ItemNumber.js";
type Change = (transform: (effects: Effect[]) => Effect[], label: string) => void;
/** One effect: type, color, visibility, remove and its numeric fields. Edits preview through the list preview. */
export function EffectRow({
  effect,
  index,
  getCanEdit,
  preview,
  pickerOpen,
  onPicker,
  change,
  onType,
}: {
  effect: Effect;
  index: number;
  getCanEdit: () => boolean;
  preview: ReturnType<typeof useItemPreview<"effects">>;
  pickerOpen: boolean;
  onPicker: (open: boolean) => void;
  change: Change;
  onType: (type: Effect["type"]) => void;
}) {
  const can = getCanEdit();
  const name = effectLabel(effect.type);
  const options = EFFECT_OPTIONS.some((option) => option.value === effect.type)
    ? EFFECT_OPTIONS
    : [...EFFECT_OPTIONS, { value: effect.type, label: name, disabled: true }];
  const number = (
    label: string,
    value: number,
    patch: (value: number, item: Effect) => Partial<Effect>,
    min = 0,
  ) => (
    <ItemNumber
      label={`${name} ${index + 1} ${label}`}
      value={value}
      min={min}
      getCanEdit={getCanEdit}
      onPreview={(next) => preview.apply(index, (item) => patch(next, item))}
      onCommit={preview.commit}
      onCancel={preview.cancel}
    />
  );
  return (
    <div className="relative space-y-1 rounded-sm bg-muted p-1">
      <div className="flex h-6 items-center gap-1">
        <button
          type="button"
          title="Color"
          aria-label={`Edit ${name} ${index + 1} color`}
          disabled={!can}
          onClick={() => onPicker(!pickerOpen)}
          className="interactive-surface size-4 shrink-0 rounded-compact-control border border-border"
          style={{ background: colorToCSS(effect.color) }}
        />
        <InspectorSelect
          label={`${name} ${index + 1} type`}
          className="min-w-0 flex-1"
          value={effect.type}
          disabled={!can}
          options={options}
          onChange={onType}
        />
        <ChromeButton
          tooltip={effect.visible ? "Hide" : "Show"}
          aria-label={`${effect.visible ? "Hide" : "Show"} ${name} ${index + 1}`}
          disabled={!can}
          onClick={() =>
            change(
              (list) =>
                list.map((entry, at) =>
                  at === index ? { ...entry, visible: !entry.visible } : entry,
                ),
              "Toggle effect",
            )
          }
        >
          {effect.visible ? <Eye size={12} /> : <EyeOff size={12} />}
        </ChromeButton>
        <ChromeButton
          tooltip="Remove"
          aria-label={`Remove ${name} ${index + 1}`}
          disabled={!can}
          onClick={() => {
            onPicker(false);
            change((list) => list.filter((_, at) => at !== index), "Remove effect");
          }}
        >
          <Minus size={12} />
        </ChromeButton>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {isShadow(effect.type) && (
          <>
            {number("X", effect.offset.x, (x, item) => ({ offset: { ...item.offset, x } }), -Infinity)}
            {number("Y", effect.offset.y, (y, item) => ({ offset: { ...item.offset, y } }), -Infinity)}
          </>
        )}
        {number("blur", effect.radius, (radius) => ({ radius }))}
        {isShadow(effect.type) &&
          number("spread", effect.spread, (spread) => ({ spread }), -Infinity)}
      </div>
      {pickerOpen && (
        <CanvasColorPicker
          color={effect.color}
          onChange={(next) => preview.apply(index, () => ({ color: next }))}
          onCancel={() => {
            preview.cancel();
            onPicker(false);
          }}
          onInvalid={preview.cancel}
          onCommit={() => {
            preview.commit();
            onPicker(false);
          }}
        />
      )}
    </div>
  );
}
