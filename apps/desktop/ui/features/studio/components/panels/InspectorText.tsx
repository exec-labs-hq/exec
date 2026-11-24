import { useState } from "react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Strikethrough,
  Underline,
} from "lucide-react";
import type { Editor } from "@exec-studio/core/editor";
import { fontManager } from "@exec-studio/core/text/fonts";
import type { SceneNode } from "@exec-studio/scene-graph";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import { engineStyle, styleChoices, styleKey } from "../../model/text-style.js";
import { selectedNodes, shared } from "../../model/selection.js";
import { applyToNodes } from "../../runtime/apply-edit.js";
import { useFontCatalog } from "../../runtime/useFontCatalog.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { FontFamilyPicker } from "./FontFamilyPicker.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { NumberScrubField } from "./NumberScrubField.js";
import { SectionTitle } from "./SectionTitle.js";
export const TEXT_REFUSED = "This canvas can't be changed right now.";
const H = [
  ["LEFT", AlignLeft, "Align left"],
  ["CENTER", AlignCenter, "Align center"],
  ["RIGHT", AlignRight, "Align right"],
  ["JUSTIFIED", AlignJustify, "Justify"],
] as const;
const V = [
  ["TOP", AlignVerticalJustifyStart, "Align top"],
  ["CENTER", AlignVerticalJustifyCenter, "Align middle"],
  ["BOTTOM", AlignVerticalJustifyEnd, "Align bottom"],
] as const;
/** Text: catalog family and style, size, line height, tracking, alignment, decoration. */
export function InspectorText({
  editor,
  getCanEdit,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
}) {
  const nodes = selectedNodes(editor);
  const [wanted, setWanted] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const catalog = useFontCatalog(wanted);
  const lead = nodes[0];
  if (!lead || nodes.some((node) => node.type !== "TEXT")) return null;
  const identity = nodes.map((node) => node.id).join("\0");
  const family = shared(nodes, (node) => node.fontFamily);
  const weight = shared(nodes, (node) => node.fontWeight);
  const italic = shared(nodes, (node) => node.italic);
  const known =
    catalog.status === "ready"
      ? catalog.families.find((entry) => entry.family === family)
      : undefined;
  const choices = styleChoices(known);
  const current = weight === null || italic === null ? null : styleKey(weight, italic);
  const set = (changes: Partial<SceneNode>, label: string) =>
    applyToNodes(editor, getCanEdit, nodes, changes, label);
  const stillSelected = () =>
    selectedNodes(editor).map((node) => node.id).join("\0") === identity;
  // The load is async: authority is re-read after it and a changed selection drops the edit.
  const chooseFamily = async (next: string) => {
    setNotice(null);
    if (!getCanEdit()) return setNotice(TEXT_REFUSED);
    await fontManager.loadFont(next, engineStyle(lead.fontWeight, lead.italic)).catch(() => null);
    if (!stillSelected()) return;
    if (!set({ fontFamily: next }, "Change font")) setNotice(TEXT_REFUSED);
  };
  const chooseStyle = async (key: string) => {
    setNotice(null);
    const style = choices.find((entry) => entry.key === key);
    if (!style) return;
    if (!set({ fontWeight: style.weight, italic: style.italic }, "Change font style"))
      return setNotice(TEXT_REFUSED);
    const faces = new Set(nodes.map((node) => node.fontFamily));
    await Promise.all(
      [...faces].map((name) =>
        fontManager.loadFont(name, engineStyle(style.weight, style.italic)).catch(() => null),
      ),
    );
  };
  const automatic = nodes.every((node) => node.lineHeight === null);
  const fixed = nodes.every((node) => node.lineHeight !== null);
  const decoration = shared(nodes, (node) => node.textDecoration);
  const align = shared(nodes, (node) => node.textAlignHorizontal);
  const vertical = shared(nodes, (node) => node.textAlignVertical);
  return (
    <section className="space-y-2 border-t border-border p-3">
      <SectionTitle>Text</SectionTitle>
      <FontFamilyPicker
        value={family}
        catalog={catalog}
        disabled={!getCanEdit()}
        onOpen={() => setWanted(true)}
        onSelect={(next) => void chooseFamily(next)}
      />
      <InspectorSelect
        label="Font style"
        className="w-full"
        value={current ?? ""}
        mixed={current === null}
        disabled={!getCanEdit()}
        options={choices.map((entry) => ({ value: entry.key, label: entry.label }))}
        onChange={(key) => void chooseStyle(key)}
      />
      <div className="grid grid-cols-2 gap-2">
        <NumberScrubField editor={editor} field="fontSize" label="Font size" getCanEdit={getCanEdit} />
        <NumberScrubField editor={editor} field="letterSpacing" label="Tracking" getCanEdit={getCanEdit} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <InspectorSelect
          label="Line height mode"
          value={automatic ? "AUTO" : fixed ? "FIXED" : ""}
          mixed={!automatic && !fixed}
          disabled={!getCanEdit()}
          options={[
            { value: "AUTO", label: "Auto" },
            { value: "FIXED", label: "Fixed" },
          ]}
          onChange={(mode) => {
            setNotice(null);
            if (!getCanEdit()) return setNotice(TEXT_REFUSED);
            editor.undo.runBatch("Set line height", () =>
              nodes.forEach((node) =>
                editor.updateNodeWithUndo(
                  node.id,
                  {
                    lineHeight:
                      mode === "AUTO"
                        ? null
                        : (node.lineHeight ?? Math.round((node.fontSize || 14) * 1.2)),
                  },
                  "Set line height",
                ),
              ),
            );
          }}
        />
        {fixed && (
          <NumberScrubField editor={editor} field="lineHeight" label="Line height" getCanEdit={getCanEdit} />
        )}
      </div>
      <div className="flex" role="group" aria-label="Text alignment">
        {H.map(([value, Glyph, tip]) => (
          <ChromeButton
            key={value}
            aria-label={`Text align ${value.toLowerCase()}`}
            tooltip={tip}
            aria-pressed={align === value}
            disabled={!getCanEdit()}
            onClick={() => set({ textAlignHorizontal: value }, "Align text")}
          >
            <Glyph size={14} />
          </ChromeButton>
        ))}
        {V.map(([value, Glyph, tip]) => (
          <ChromeButton
            key={value}
            aria-label={`Text vertical align ${value.toLowerCase()}`}
            tooltip={tip}
            aria-pressed={vertical === value}
            disabled={!getCanEdit()}
            onClick={() => set({ textAlignVertical: value }, "Align text vertically")}
          >
            <Glyph size={14} />
          </ChromeButton>
        ))}
        {(
          [
            ["UNDERLINE", "Underline", Underline],
            ["STRIKETHROUGH", "Strikethrough", Strikethrough],
          ] as const
        ).map(([value, name, Glyph]) => (
          <ChromeButton
            key={value}
            aria-label={name}
            tooltip={name}
            aria-pressed={decoration === value}
            disabled={!getCanEdit()}
            onClick={() =>
              set({ textDecoration: decoration === value ? "NONE" : value }, `Toggle ${name.toLowerCase()}`)
            }
          >
            <Glyph size={14} />
          </ChromeButton>
        ))}
      </div>
      {notice && <ErrorNotice title={notice} onDismiss={() => setNotice(null)} />}
    </section>
  );
}
