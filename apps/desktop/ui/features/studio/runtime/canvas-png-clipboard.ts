import type { Editor } from '@exec-studio/core/editor';

const LIMIT_SIDE = 4096;
const LIMIT_AREA = 4_000_000;
const MAX_SELECTION = 256;

export async function copyCanvasPng(
  owner: Window, editor: Editor, ids: string[], settle: () => Promise<void>, stillCurrent: () => boolean,
): Promise<void> {
  const realm = owner as Window & typeof globalThis;
  if (!ids.length || ids.length > MAX_SELECTION || !owner.navigator.clipboard?.write || typeof realm.ClipboardItem === 'undefined') {
    throw new Error('PNG clipboard is unavailable.');
  }
  const graph = editor.graph;
  const pageId = editor.state.currentPageId;
  const png = async (): Promise<Blob> => {
    await settle();
    if (!stillCurrent() || editor.graph !== graph || editor.state.currentPageId !== pageId) {
      throw new Error('This canvas changed. Try again.');
    }
    const { computeContentBounds, headlessRenderNodes } = await import('@exec-studio/core/io/formats/raster');
    const bounds = computeContentBounds(graph, ids);
    if (!bounds) throw new Error('The selection is empty.');
    const width = bounds.maxX - bounds.minX;
    const height = bounds.maxY - bounds.minY;
    const scale = Math.min(2, LIMIT_SIDE / Math.max(width, height), Math.sqrt(LIMIT_AREA / (width * height)));
    if (!(width > 0 && height > 0 && scale > 0)) throw new Error('The selection has no image.');
    const image = await headlessRenderNodes(graph, pageId, ids, {
      scale, region: { x: bounds.minX, y: bounds.minY, width, height },
    });
    if (!image || !stillCurrent() || editor.graph !== graph || editor.state.currentPageId !== pageId) {
      throw new Error('This canvas changed. Try again.');
    }
    return new realm.Blob([new Uint8Array(image)], { type: 'image/png' });
  };
  // WebKit requires write() during the user gesture, while the image can resolve asynchronously.
  const data = png();
  void data.catch(() => undefined);
  return owner.navigator.clipboard.write([new realm.ClipboardItem({ 'image/png': data })]);
}
