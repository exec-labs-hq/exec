import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const desktopUi = new URL('../../ui/', import.meta.url).href;
const terminalStyle = new URL('../../node_modules/@xterm/xterm/css/xterm.css', import.meta.url).href;
const terminalModules = new Map([
  ['@xterm/xterm', new URL('../../node_modules/@xterm/xterm/lib/xterm.mjs', import.meta.url).href],
  ['@xterm/addon-fit', new URL('../../node_modules/@xterm/addon-fit/lib/addon-fit.mjs', import.meta.url).href],
]);

// Node behavior tests need UI side-effect styles to load, while Vite/Vitest
// remain responsible for rendering and validating the styles themselves.
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Vite chooses the packages' ESM entry. Match that choice for Node tests
    // without changing any other dependency or suppressing resolution errors.
    return nextResolve(terminalModules.get(specifier) ?? specifier, context);
  },
  load(url, context, nextLoad) {
    if ((!url.startsWith(desktopUi) && url !== terminalStyle) || !new URL(url).pathname.endsWith('.css')) {
      return nextLoad(url, context);
    }
    // Read the actual file so missing or unreadable imports still fail normally.
    readFileSync(new URL(url));
    return { format: 'module', source: 'export {};', shortCircuit: true };
  },
});
