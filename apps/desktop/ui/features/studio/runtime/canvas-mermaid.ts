import type { Editor } from '@exec-studio/core/editor';
import { refreshSketchConnectors, sketchBindingPatch, sketchLine, sketchStylePatch } from '@exec-studio/core/sketch';
import type { Vector } from '@exec-studio/scene-graph';
import { colorToFill } from '@exec-studio/scene-graph/color';
import type { CanvasAuthoringColors } from './canvas-authoring-colors.js';
import { insertMermaidArtwork, prepareMermaidArtwork } from './canvas-mermaid-artwork.js';
import { DIAGRAM_LIMIT, readFlowchart, type DiagramNode } from './canvas-mermaid-flowchart.js';

const SOURCE_LIMIT = 12_000;
const midpoint = (a: Vector, b: Vector) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export async function prepareCanvasMermaid(source: string, colors: CanvasAuthoringColors) {
  if (!source.trim() || source.length > SOURCE_LIMIT) throw new Error('Enter a Mermaid diagram under 12,000 characters.');
  const { render, parse } = await import('pele');
  const model = parse(source, { limit: SOURCE_LIMIT, maxEdges: DIAGRAM_LIMIT });
  const diagram = render(model, {
    links: false, images: false, responsive: false, limit: SOURCE_LIMIT, maxEdges: DIAGRAM_LIMIT, outputLimit: 180_000,
  });
  if (![diagram.width, diagram.height].every(value => Number.isFinite(value) && value > 0 && value <= 30_000)) {
    throw new Error('This diagram is too large for the canvas.');
  }
  // Pele owns layout. Read just the geometry of its detached SVG and build independent native layers
  // when they match what Pele drew. Everything else keeps Pele's drawing as editable artwork.
  const svg = new DOMParser().parseFromString(diagram.svg, 'image/svg+xml');
  const flowchart = model.type === 'flowchart' ? readFlowchart(model, svg, diagram.width, diagram.height) : null;
  return flowchart ?? prepareMermaidArtwork(svg, diagram.width, diagram.height, colors);
}

type CanvasDiagram = Awaited<ReturnType<typeof prepareCanvasMermaid>>;
type EditorColor = ReturnType<typeof colorToFill>;

function addLabel(editor: Editor, parentId: string, label: string, x: number, y: number, width: number, height: number, fill: EditorColor) {
  if (!label) return;
  const id = editor.createShape('TEXT', x, y, width, height, parentId, label.slice(0, 80));
  editor.updateNodeWithUndo(id, {
    text: label, textAutoResize: 'NONE', textAlignHorizontal: 'CENTER', textAlignVertical: 'CENTER',
    fontSize: 14, fills: [fill],
  });
}

export function insertCanvasMermaid(editor: Editor, pageId: string, diagram: CanvasDiagram, center: Vector, colors: CanvasAuthoringColors) {
  if (diagram.kind === 'artwork') return insertMermaidArtwork(editor, pageId, diagram, center, colors);
  const origin = { x: center.x - diagram.width / 2, y: center.y - diagram.height / 2 };
  const theme = { ...colors, strokeWidth: 1.5 };
  const labelFill = colorToFill(colors.label);
  const graph = editor.graph;
  const byId = new Map<string, { id: string; node: DiagramNode }>();
  editor.undo.runBatch('Insert diagram', () => {
    const root = editor.createShape('FRAME', origin.x, origin.y, diagram.width + 32, diagram.height + 32, pageId, 'Mermaid diagram');
    editor.updateNodeWithUndo(root, { fills: [], clipsContent: false });
    for (const node of diagram.nodes) {
      const container = editor.createShape('FRAME', node.x + 16 - node.width / 2, node.y + 16 - node.height / 2,
        node.width, node.height, root, node.label.slice(0, 80));
      editor.updateNodeWithUndo(container, { fills: [], clipsContent: false });
      const id = editor.createShape(node.shape, 0, 0, node.width, node.height, container, 'Shape');
      editor.updateNodeWithUndo(id, {
        ...sketchStylePatch(graph.getNode(id)!, theme),
        ...(node.shape === 'POLYGON' ? { pointCount: 4 } : { cornerRadius: node.radius }),
      });
      addLabel(editor, container, node.label, 0, 0, node.width, node.height, labelFill);
      byId.set(node.id, { id, node });
    }
    for (const edge of diagram.edges) {
      const start = byId.get(edge.start);
      const end = byId.get(edge.end);
      if (!start || !end) continue;
      const from = { x: start.node.x + 16, y: start.node.y + 16 };
      const to = { x: end.node.x + 16, y: end.node.y + 16 };
      const id = editor.createShape('LINE', 0, 0, 0, 0, root, edge.arrow ? 'Arrow' : 'Connection');
      const shaft = graph.getNode(id)!;
      const binding = sketchBindingPatch(shaft, { start: start.id, end: end.id }, edge.arrow ? 'ARROW_LINES' : 'ROUND');
      const style = sketchStylePatch({ ...shaft, ...binding }, { stroke: theme.stroke, strokeWidth: 1.5, strokePattern: edge.dashed ? 'dash' : 'solid' });
      editor.updateNodeWithUndo(id, {
        ...binding, ...style, ...sketchLine(from, to),
      });
    }
    for (const edge of diagram.edges) {
      const start = byId.get(edge.start)?.node;
      const end = byId.get(edge.end)?.node;
      if (!start || !end) continue;
      const at = midpoint(start, end);
      addLabel(editor, root, edge.label, at.x - 64, at.y + 4, 160, 24, labelFill);
    }
    refreshSketchConnectors(graph, pageId, new Set([root]));
    editor.select([root]);
  });
}
