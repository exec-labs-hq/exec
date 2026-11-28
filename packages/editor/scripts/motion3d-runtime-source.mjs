/** Realm document for the sandboxed 3D runtime. The runtime itself is real source under `motion3d-runtime/`. */
export function buildMotion3DRealmHtml() {
  return [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="UTF-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\' exec-studio: execmedia:; style-src \'unsafe-inline\'; img-src blob: data:; connect-src \'none\'; frame-src \'none\'; child-src \'none\'; worker-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">',
    '<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent;}canvas{display:block;width:1px;height:1px;}</style>',
    '</head><body><canvas id="gl" width="1" height="1"></canvas><script src="./motion3d-runtime.iife.js"></script></body></html>',
    '',
  ].join('\n');
}
