/** Controls, pointer pan, wheel zoom, and keyboard bindings for the Mermaid canvas. */

const KEY_ZOOM_FACTOR = 1.15;
const WHEEL_ZOOM_SENSITIVITY = 0.0015;
const PINCH_ZOOM_SENSITIVITY = 0.01;
const KEY_PAN_STEP = 24;
const SVG_NS = 'http://www.w3.org/2000/svg';

export const CODE_ICON_PATHS = ['m16 18 6-6-6-6', 'm8 6-6 6 6 6', 'm13 4-2 16'] as const;
export const RESET_ICON_PATHS = ['M3 12a9 9 0 1 0 2.64-6.36L3 8', 'M3 3v5h5'] as const;

export interface CanvasStageDriver {
  panBy(dx: number, dy: number): void;
  setPan(x: number, y: number): void;
  getPan(): { x: number; y: number };
  zoomAt(clientX: number, clientY: number, factor: number): void;
  zoomAtCenter(factor: number): void;
  fitToViewport(): void;
  toggleEditing(): boolean;
  isEditingTarget(target: EventTarget | null): boolean;
}

export function setButtonIcon(button: HTMLButtonElement, paths: readonly string[]): void {
  const icon = document.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('class', 'cm-mermaid-canvas-button-icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('focusable', 'false');
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    icon.append(path);
  }
  button.replaceChildren(icon);
}

export function makeCanvasButton(label: string, title: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  return button;
}

export function mountCanvasClusters(
  host: HTMLElement,
  opts: {
    editingEnabled: boolean;
    onToggleEdit: () => void;
    onClose?: () => void;
    onExpand?: () => void;
    onReset: () => void;
    onZoomIn: () => void;
    onZoomOut: () => void;
  },
): { updateEditButton: (editing: boolean) => void } {
  const topCluster = document.createElement('div');
  topCluster.className = 'cm-mermaid-canvas-top';

  let editButton: HTMLButtonElement | null = null;
  const updateEditButton = (editing: boolean): void => {
    if (!editButton) return;
    const title = editing ? 'Preview' : 'Edit code';
    setButtonIcon(editButton, CODE_ICON_PATHS);
    editButton.title = title;
    editButton.setAttribute('aria-label', title);
    editButton.setAttribute('aria-pressed', String(editing));
    editButton.classList.toggle('is-active', editing);
  };

  if (opts.editingEnabled) {
    editButton = makeCanvasButton('', 'Edit code');
    editButton.classList.add('cm-mermaid-canvas-edit', 'cm-mermaid-canvas-icon-btn');
    updateEditButton(false);
    editButton.addEventListener('click', opts.onToggleEdit);
    topCluster.append(editButton);
  }

  if (opts.onClose) {
    const closeButton = makeCanvasButton('✕', 'Close fullscreen');
    closeButton.classList.add('cm-mermaid-canvas-icon-btn');
    closeButton.addEventListener('click', () => opts.onClose?.());
    topCluster.append(closeButton);
  }

  const zoomCluster = document.createElement('div');
  zoomCluster.className = 'cm-mermaid-canvas-zoom';

  if (opts.onExpand) {
    const expandButton = makeCanvasButton('⛶', 'Open in fullscreen');
    expandButton.classList.add('cm-mermaid-canvas-zoom-btn');
    expandButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      host.focus();
      opts.onExpand?.();
    });
    zoomCluster.append(expandButton);
  }

  const resetButton = makeCanvasButton('', 'Reset zoom and pan');
  const zoomInButton = makeCanvasButton('+', 'Zoom in');
  const zoomOutButton = makeCanvasButton('−', 'Zoom out');
  resetButton.classList.add('cm-mermaid-canvas-zoom-btn');
  setButtonIcon(resetButton, RESET_ICON_PATHS);
  zoomInButton.classList.add('cm-mermaid-canvas-zoom-btn');
  zoomOutButton.classList.add('cm-mermaid-canvas-zoom-btn');
  resetButton.addEventListener('click', () => { opts.onReset(); host.focus(); });
  zoomInButton.addEventListener('click', () => { opts.onZoomIn(); host.focus(); });
  zoomOutButton.addEventListener('click', () => { opts.onZoomOut(); host.focus(); });
  zoomCluster.append(resetButton, zoomInButton, zoomOutButton);

  host.append(topCluster, zoomCluster);
  return { updateEditButton };
}

export function attachCanvasInteractions(
  host: HTMLElement,
  viewport: HTMLElement,
  driver: CanvasStageDriver,
): void {
  let dragPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartPanX = 0;
  let dragStartPanY = 0;

  viewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const pan = driver.getPan();
    dragPointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragStartPanX = pan.x;
    dragStartPanY = pan.y;
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add('is-dragging');
    host.focus();
    event.preventDefault();
  });

  viewport.addEventListener('pointermove', (event) => {
    if (dragPointerId !== event.pointerId) return;
    driver.setPan(
      dragStartPanX + (event.clientX - dragStartX),
      dragStartPanY + (event.clientY - dragStartY),
    );
  });

  const endDrag = (event: PointerEvent): void => {
    if (dragPointerId !== event.pointerId) return;
    dragPointerId = null;
    viewport.classList.remove('is-dragging');
    if (viewport.hasPointerCapture(event.pointerId)) {
      viewport.releasePointerCapture(event.pointerId);
    }
  };
  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);

  viewport.addEventListener(
    'wheel',
    (event) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      const sensitivity =
        event.ctrlKey && !event.metaKey ? PINCH_ZOOM_SENSITIVITY : WHEEL_ZOOM_SENSITIVITY;
      driver.zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * sensitivity));
    },
    { passive: false },
  );

  host.addEventListener('keydown', (event) => {
    if (driver.isEditingTarget(event.target)) return;
    if (event.target instanceof HTMLButtonElement) return;
    if (event.metaKey || event.ctrlKey) return;
    let handled = true;
    switch (event.key) {
      case 'ArrowUp': driver.panBy(0, KEY_PAN_STEP); break;
      case 'ArrowDown': driver.panBy(0, -KEY_PAN_STEP); break;
      case 'ArrowLeft': driver.panBy(KEY_PAN_STEP, 0); break;
      case 'ArrowRight': driver.panBy(-KEY_PAN_STEP, 0); break;
      case '+':
      case '=': driver.zoomAtCenter(KEY_ZOOM_FACTOR); break;
      case '-':
      case '_': driver.zoomAtCenter(1 / KEY_ZOOM_FACTOR); break;
      case '0': driver.fitToViewport(); break;
      case 'Enter': handled = driver.toggleEditing(); break;
      default: handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
}
