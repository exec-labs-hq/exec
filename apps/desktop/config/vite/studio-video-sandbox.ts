/** Guard the optional same-origin fast paths in the vendored video player desktop browser assets. */
type Edit = readonly [needle: string, replacement: string, occurrences: number];

const opaque = (frame: string) => `${frame}.hasAttribute("sandbox")&&!${frame}.sandbox.contains("allow-same-origin")`;
const direct = (frame: string, access: string) => [`${frame}.${access}`, `((${opaque(frame)})?null:${frame}.${access})`] as const;

const PLAYER_EDITS: readonly Edit[] = [
  [...direct('this.iframe', 'contentDocument'), 3],
  [...direct('this._iframe', 'contentDocument'), 6],
  [...direct('this.iframe', 'contentWindow?.__hyperframes'), 2],
  [...direct('this.iframe', 'contentWindow?.__player'), 1],
  ['_poll(e){let n=this._iframe.contentWindow;', `_poll(e){if(${opaque('this._iframe')})return null;let n=this._iframe.contentWindow;`, 1],
  ['resolveDirectTimelineAdapter(){try{let e=this._iframe.contentWindow;', `resolveDirectTimelineAdapter(){if(${opaque('this._iframe')})return null;try{let e=this._iframe.contentWindow;`, 1],
  ['t.defaultView?.frameElement?.hasAttribute(dt)', '(t.defaultView?.origin!=="null"&&t.defaultView?.frameElement?.hasAttribute(dt))', 1],
];
const RUNTIME_EDITS: readonly Edit[] = [
  ['e.defaultView?.frameElement?.hasAttribute(iN)', '(e.defaultView?.origin!=="null"&&e.defaultView?.frameElement?.hasAttribute(iN))', 1],
];

/** The iframe keeps its opaque origin and uses postMessage. The files in vendor/ stay byte-identical. */
export function guardStudioVideoSandbox(name: string, bytes: Buffer): Buffer {
  const edits = name === 'player.js' ? PLAYER_EDITS : name === 'hf-runtime.iife.js' ? RUNTIME_EDITS : null;
  if (!edits) return bytes;
  let source = bytes.toString('utf8');
  for (const [needle, replacement, count] of edits) {
    const parts = source.split(needle);
    if (parts.length - 1 !== count) throw new Error(`Update the pinned video player sandbox guards for ${name}.`);
    source = parts.join(replacement);
  }
  return Buffer.from(source);
}
