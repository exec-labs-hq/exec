import { EXEC_KIT_CORE_JS } from './core-js.js';
import { EXEC_KIT_TIMELINE_JS } from './timeline-js.js';
import { EXEC_KIT_UIDEMO_JS } from './uidemo-js.js';
import { EXEC_KIT_SCOPE_JS } from './scope-js.js';

export const EXEC_KIT_FILENAME = 'exec-kit.iife.js' as const;
export const EXEC_KIT_VENDOR_PATH = 'vendor/exec-kit.iife.js' as const;

function stripPartMarkers(raw: string): string {
  return raw
    .replace(/^\/\*__EXEC_KIT_PART__\*\/\n?/, '')
    .replace(/\n?\/\*__EXEC_KIT_PART_END__\*\/$/, '');
}

export function buildExecKitSource(): string {
  return [
    '/* ExecKit v0.0.1 - deterministic motion kit for Exec Video */',
    '(function () {',
    '  "use strict";',
    stripPartMarkers(EXEC_KIT_SCOPE_JS),
    stripPartMarkers(EXEC_KIT_CORE_JS),
    stripPartMarkers(EXEC_KIT_TIMELINE_JS),
    stripPartMarkers(EXEC_KIT_UIDEMO_JS),
    '  var kit = {',
    '    get id() { return resolveCompId(); },',
    '    _flush: flushCanvasLoops,',
    '    withComp: withComp,',
    '    param: param,',
    '    brand: brand,',
    '    rng: rng,',
    '    words: words,',
    '    fit: fit,',
    '    countUp: countUp,',
    '    typewriter: typewriter,',
    '    draw: draw,',
    '    stagger: stagger,',
    '    _scope: makeScope,',
    '    canvasLoop: canvasLoop,',
    '    uiDemo: { run: runUiDemo }',
    '  };',
    '  win.ExecKit = kit;',
    '  globalThis.ExecKit = kit;',
    '})();',
    '',
  ].join('\n');
}
