import type { Editor } from '@exec-studio/core/editor';
import type { PerformanceScene, PerformanceTarget } from '../model/canvas-performance.js';

/** Reads only numeric fixture state; decoded-cache iteration never touches LRU recency. */
export function canvasPerformanceTarget(editor: Editor, canvas: HTMLCanvasElement): PerformanceTarget {
  return {
    identity: () => ({ pageId: editor.state.currentPageId, sceneVersion: editor.state.sceneVersion }),
    scene(): PerformanceScene {
      const hashes = new Set<string>();
      const visited = new Set<string>();
      const pending = [...editor.graph.getChildren(editor.state.currentPageId)];
      let imageNodes = 0;
      while (pending.length) {
        const node = pending.pop()!;
        if (visited.has(node.id) || !node.visible) continue;
        visited.add(node.id);
        let image = false;
        for (const fill of node.fills) {
          if (fill.visible && fill.type === 'IMAGE' && fill.imageHash) {
            hashes.add(fill.imageHash); image = true;
          }
        }
        if (image) imageNodes += 1;
        pending.push(...editor.graph.getChildren(node.id));
      }
      const decoded = new Set<string>();
      for (const [key] of editor.renderer?.imageCache.entries() ?? []) {
        const hash = key.split(':', 1)[0]!;
        if (hashes.has(hash)) decoded.add(hash);
      }
      const nodes = visited.size;
      return {
        fixture: nodes === 2000 && hashes.size === 0 ? 'nodes'
          : nodes === 200 && imageNodes === 200 && hashes.size === 200 ? 'images' : null,
        nodes, imageNodes, distinctHashes: hashes.size,
        loadedHashes: [...hashes].filter(hash => (editor.graph.images.get(hash)?.byteLength ?? 0) > 0).length,
        decodedHashes: decoded.size,
        cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight,
        backingWidth: canvas.width, backingHeight: canvas.height, dpr: window.devicePixelRatio,
        viewport: { panX: editor.state.panX, panY: editor.state.panY, zoom: editor.state.zoom },
      };
    },
    move(mode, elapsed, starting) {
      const wave = Math.sin(elapsed / 300);
      if (mode === 'pan') editor.pan(starting.panX + wave * 24 - editor.state.panX, 0);
      else editor.setZoomAroundPoint(starting.zoom * (1 + wave * 0.08), canvas.clientWidth / 2, canvas.clientHeight / 2);
    },
    restore(starting) {
      editor.setZoomAroundPoint(starting.zoom, canvas.clientWidth / 2, canvas.clientHeight / 2);
      editor.pan(starting.panX - editor.state.panX, starting.panY - editor.state.panY);
    },
  };
}
