/**
 * Ensures `document.compatMode` reports standard mode (`CSS1Compat`) in test
 * environments (such as Vitest jsdom) before `katex` evaluates its module-load
 * quirks-mode check.
 */
if (typeof document !== 'undefined' && document.compatMode !== 'CSS1Compat') {
  try {
    Object.defineProperty(document, 'compatMode', {
      value: 'CSS1Compat',
      configurable: true,
    });
  } catch {
    // Ignore if document.compatMode is non-configurable.
  }
}
