/** Fullscreen modal overlay for exploring Mermaid diagrams with pan, zoom, and reset. */
import { extractMermaidBody, mountMermaidCanvas } from './mermaidCanvas.js';
import { renderMermaid } from './mermaid.js';

export function openMermaidFullscreen(source: string, ariaLabel: string): void {
  const diagram = renderMermaid(extractMermaidBody(source).trim());

  const overlay = document.createElement('div');
  overlay.className = 'cm-mermaid-fullscreen';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', ariaLabel);
  overlay.tabIndex = -1;

  const host = document.createElement('div');
  host.className = 'cm-mermaid-canvas cm-mermaid-fullscreen-canvas';
  host.tabIndex = 0;
  overlay.append(host);

  const previouslyFocused =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown, true);
    canvasHandle.destroy();
    previouslyFocused?.focus({ preventScroll: true });

    overlay.classList.remove('is-open');
    let removed = false;
    const finalize = (): void => {
      if (removed) return;
      removed = true;
      overlay.remove();
    };
    host.addEventListener('transitionend', finalize, { once: true });
    setTimeout(finalize, 240);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = Array.from(
        overlay.querySelectorAll<HTMLElement>(
          '.cm-mermaid-canvas[tabindex="0"], button:not([disabled])',
        ),
      );
      if (focusables.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const currentIndex = active ? focusables.indexOf(active) : -1;
      const nextIndex = event.shiftKey
        ? (currentIndex <= 0 ? focusables.length - 1 : currentIndex - 1)
        : (currentIndex < 0 || currentIndex >= focusables.length - 1 ? 0 : currentIndex + 1);
      event.preventDefault();
      event.stopPropagation();
      focusables[nextIndex]?.focus({ preventScroll: true });
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });

  const canvasHandle = mountMermaidCanvas(host, {
    diagram,
    ariaLabel,
    onClose: close,
  });

  document.body.append(overlay);
  host.focus();

  void overlay.getBoundingClientRect();
  requestAnimationFrame(() => overlay.classList.add('is-open'));
}
