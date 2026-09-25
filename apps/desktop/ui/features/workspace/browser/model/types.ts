/**
 * Live state of a browser surface, pushed from the native webview.
 *
 * Mirrors the Rust `BrowserSurfaceState` (see src-tauri/src/browser/mod.rs).
 * `url` and `loading` are authoritative; `title` is the page's own title, or
 * its address until it sets one; `canGoBack` / `canGoForward` come from the
 * shell-owned navigation model.
 */
export interface BrowserSurfaceState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

/** The state of a webview that has not reported yet: blank and idle. */
export function initialBrowserSurfaceState(url: string): BrowserSurfaceState {
  return {
    url,
    title: url,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
}

export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ViewportPreset = 'responsive' | 'desktop' | 'tablet' | 'mobile';

export interface ViewportDimensions {
  width: number | null;
  height: number | null;
  label: string;
}

export const VIEWPORT_PRESETS: Record<ViewportPreset, ViewportDimensions> = {
  responsive: { width: null, height: null, label: 'Responsive' },
  desktop: { width: 1920, height: 1080, label: 'Desktop (1920×1080)' },
  tablet: { width: 768, height: 1024, label: 'Tablet (768×1024)' },
  mobile: { width: 375, height: 667, label: 'Mobile (375×667)' },
};

export interface GrabbedElementContext {
  url: string;
  tag: string;
  role: string;
  selector: string;
  dimensions: string;
  nearbyContext: string[];
  computedStyles: Record<string, string>;
  html: string;
  ancestorPath: string;
  fullDomPath: string;
}
