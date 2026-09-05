# The diagnostic overlay

## Contents

- Why an overlay
- Drop-in overlay
- Standard event probes
- Guard probes
- Removal checklist

## Why an overlay

A Tauri webview has no readable console from the terminal, and attaching devtools changes focus, which is often the thing under investigation.
Rendering the trace into the window makes a screenshot the transcript, and Fast Refresh installs it without losing app state.

## Drop-in overlay

Add near the top of the suspect component's module, marked as temporary:

```tsx
// TEMPORARY DIAGNOSTIC
const diagLog: string[] = [];
let diagRender: (() => void) | null = null;
function diag(line: string): void {
  diagLog.push(`${diagLog.length}: ${line}`);
  if (diagLog.length > 14) diagLog.shift();
  diagRender?.();
}
function describe(node: unknown): string {
  if (!(node instanceof Element)) return node === null ? 'null' : String(node);
  const label = node.getAttribute('aria-label');
  return `${node.tagName.toLowerCase()}${label ? `[${label}]` : ''}`;
}
```

Subscribe exactly one instance so a shared component does not fight itself:

```tsx
const [, forceDiag] = useState(0);
useEffect(() => {
  if (layout !== 'home') return;          // pick the single instance under test
  diagRender = () => forceDiag((n) => n + 1);
  return () => { diagRender = null; };
}, [layout]);
```

Render it above everything, non-interactive so it cannot alter hit testing:

```tsx
{layout === 'home' && (
  <div style={{
    position: 'fixed', top: 0, left: 0, right: 0, zIndex: 99999,
    background: 'rgba(0,0,0,0.88)', color: '#0f0', font: '11px monospace',
    padding: '4px', pointerEvents: 'none', whiteSpace: 'pre-wrap',
  }}>
    {diagLog.join('\n') || 'diag ready'}
  </div>
)}
```

Raw colors and inline styles are acceptable here only because the overlay is deleted before the change is proposed.
It must never survive into a commit.

## Standard event probes

Instrument the whole pointer sequence, not only the handler you suspect.
The gap between two adjacent lines is the finding.

```tsx
onPointerDownCapture={(event) => { diag(`pointerdown ${describe(event.target)}`); setExpanded(true); }}
onPointerUpCapture={(event) => diag(`pointerup ${describe(event.target)}`)}
onClickCapture={(event) => diag(`click ${describe(event.target)}`)}
onBlur={(event) => diag(
  `blur from=${describe(event.target)} related=${describe(event.relatedTarget)} active=${describe(document.activeElement)}`,
)}
```

For a document-level capture listener, log whether the target really was inside the component:

```tsx
diag(`doc pointerdown target=${describe(event.target)} inside=${
  event.target instanceof Node && !!composerRef.current?.contains(event.target)}`);
```

## Guard probes

Log twice inside the handler that should run: once on the first line, before any early return, printing every value in the guard, and once after the guard on the success path.

```tsx
diag(`SUBMIT capture=${captureMode} onCapture=${onCapture !== undefined} repo=${selectedRepositoryId} len=${value.length} submitting=${submitting} unavail=${isUnavailable} harness=${harnessId}`);
```

- No line: the handler was never called. The bug is in event delivery, so read the pointer trace above.
- One line: a guard blocked it, and the printed values name the blocker.
- Two lines: delivery and guards are fine. Move downstream to state and render.

## Removal checklist

- Delete the overlay, `diag`, `describe`, the subscription effect, and every probe call.
- `grep -rn "diag(\|TEMPORARY DIAGNOSTIC" apps/desktop/ui` returns nothing.
- `git status` shows only the fix and its tests, with no repro files.
- Replay the original native click path on the clean build.
- Encode the invariant in a test that fails against the pre-fix rule.
