import type { Editor } from '@exec-studio/core/editor';
import type { Vector } from '@exec-studio/scene-graph';
import { colorToFill } from '@exec-studio/scene-graph/color';
import type { CanvasAuthoringColors } from './canvas-authoring-colors.js';

interface DiagramLabel extends Vector {
  text: string;
  size: number;
  rotation: number;
  align: 'LEFT' | 'CENTER' | 'RIGHT';
}

function readLabel(element: SVGTextElement): DiagramLabel | null {
  const text = element.textContent?.trim().slice(0, 1000) ?? '';
  if (!text.length) return null;
  let matrix = new DOMMatrix();
  let fontSize: string | null = null;
  let anchor: string | null = null;
  for (let node: Element | null = element; node && node.localName !== 'svg'; node = node.parentElement) {
    fontSize ??= node.getAttribute('font-size');
    anchor ??= node.getAttribute('text-anchor');
    const transform = (node as SVGGraphicsElement).transform?.baseVal.consolidate()?.matrix;
    if (transform) matrix = DOMMatrix.fromMatrix(transform).multiply(matrix);
  }
  const offset = matrix.transformPoint(new DOMPoint(
    Number.parseFloat(element.getAttribute('x') ?? '0'),
    Number.parseFloat(element.getAttribute('y') ?? '0'),
  ));
  const size = (Number.parseFloat(fontSize ?? '16') || 16) * Math.hypot(matrix.a, matrix.b);
  const rotation = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
  if (![offset.x, offset.y, size, rotation].every(Number.isFinite) || size < 1 || size > 120) return null;
  return {
    x: offset.x, y: offset.y, text, size, rotation,
    align: anchor === 'middle' ? 'CENTER' : anchor === 'end' ? 'RIGHT' : 'LEFT',
  };
}

export function prepareMermaidArtwork(svg: Document, width: number, height: number, colors: CanvasAuthoringColors) {
  const source = svg.documentElement;
  if (source.localName !== 'svg') throw new Error('The chart art is invalid.');
  const labels = Array.from(source.querySelectorAll('text'));
  if (labels.length > 512) throw new Error('The chart has too many labels.');
  const text = labels.map(label => readLabel(label as SVGTextElement)).filter((label): label is DiagramLabel => label !== null);
  // The imported layers consist of local chart geometry and separate editable text.
  for (const node of source.querySelectorAll('text,style,script,foreignObject,image')) node.remove();
  source.removeAttribute('style');
  const theme: Record<string, string> = {
    bg: colors.fill, fg: colors.label, m: colors.muted, l: colors.stroke, s: colors.fill,
    a: colors.fill, b: colors.stroke, c: colors.accent, r: '4px',
  };
  const markup = new XMLSerializer().serializeToString(source).replace(/var\(--_([\w-]+)\)/g,
    (_all, name: string) => theme[name] ?? colors.label);
  return { kind: 'artwork' as const, width, height, markup, text };
}

export function insertMermaidArtwork(
  editor: Editor, pageId: string, diagram: ReturnType<typeof prepareMermaidArtwork>, center: Vector, colors: CanvasAuthoringColors,
) {
  editor.undo.runBatch('Insert diagram', () => {
    if (!editor.pasteSVG(diagram.markup, center.x, center.y, pageId)) throw new Error('Canvas could not draw this diagram.');
    const root = [...editor.state.selectedIds][0];
    if (!root) throw new Error('Canvas could not create the diagram.');
    editor.updateNodeWithUndo(root, { name: 'Mermaid diagram', fills: [], clipsContent: false });
    for (const label of diagram.text) {
      const width = Math.max(40, label.text.length * label.size * 0.72);
      const offset = label.align === 'CENTER' ? width / 2 : label.align === 'RIGHT' ? width : 0;
      const id = editor.createShape('TEXT', label.x - offset, label.y - label.size, width,
        label.size * 1.4, root, label.text.slice(0, 80));
      editor.updateNodeWithUndo(id, {
        text: label.text, textAutoResize: 'NONE', textAlignHorizontal: label.align,
        fontSize: label.size, rotation: label.rotation, fills: [colorToFill(colors.label)],
      });
    }
  });
}
