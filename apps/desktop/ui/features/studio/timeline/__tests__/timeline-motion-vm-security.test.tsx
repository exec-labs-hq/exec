import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { getBlockTemplateHtml } from 'exec-video/blocks';
import { compile } from 'exec-video/compile';
import { buildTimelinePlan } from 'exec-video/model';
import { extractInlineTimelineSpec } from '../model/inline-timeline-spec.js';
import { buildPlayerSrcdoc } from '../runtime/usePlayerHandle.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const VM_PATH = path.resolve(THIS_DIR, '../runtime/player-motion-vm.js');
const BRIDGE_PATH = path.resolve(THIS_DIR, '../runtime/player-frame-bridge.js');
const MOTION_HASH = 'b'.repeat(40);

function runVmAndBridge(srcdoc: string, extraWin: Record<string, unknown> = {}) {
  const parsedDoc = new DOMParser().parseFromString(srcdoc, 'text/html');
  const tween = { fromTo: vi.fn(), to: vi.fn(), set: vi.fn() };
  const sandboxWin: Record<string, unknown> = {
    origin: 'null',
    document: parsedDoc,
    parent: { postMessage: vi.fn() },
    postMessage: vi.fn(),
    addEventListener: vi.fn(),
    gsap: { timeline: () => tween, set: vi.fn() },
    ...extraWin,
  };
  const code = `${fs.readFileSync(VM_PATH, 'utf8')}\n${fs.readFileSync(BRIDGE_PATH, 'utf8')}`;
  vm.runInNewContext(code, { window: sandboxWin, document: parsedDoc });
  return { parsedDoc, sandboxWin, tween };
}

describe('player-motion-vm, CSP origin narrowing, inline-script stripping, and audio headroom', () => {
  it('runs only the chosen branch of an unbraced if/else in a motion scene', () => {
    const html = `<html><body><div id="m_lane"></div><script>
      /*__exec_motion:m_lane__*/
      const lane = document.getElementById('m_lane');
      for (const part of ['> read checkout tests', ['strong', 'handoff']]) {
        if (typeof part === 'string') lane.appendChild(document.createTextNode(part));
        else {
          const emphasis = document.createElement(part[0]);
          emphasis.textContent = part[1];
          lane.appendChild(emphasis);
        }
      }
      function status(passed) {
        if (passed) return 'passed';
        else return 'waiting';
      }
      lane.setAttribute('data-status', status(false));;
      if (false) ; else lane.setAttribute('data-empty-branch', 'taken');
      window.__timelines.m_lane = gsap.timeline({paused: true});
      /*__exec_motion_end__*/
    </script></body></html>`;
    const { parsedDoc, sandboxWin, tween } = runVmAndBridge(buildPlayerSrcdoc(html, 'tauri://localhost'));
    const lane = parsedDoc.getElementById('m_lane');
    expect(lane?.firstChild?.textContent).toBe('> read checkout tests');
    expect(lane?.children).toHaveLength(1);
    expect(lane?.querySelector('strong')?.textContent).toBe('handoff');
    expect(lane?.getAttribute('data-status')).toBe('waiting');
    expect(lane?.getAttribute('data-empty-branch')).toBe('taken');
    expect(sandboxWin).toMatchObject({ __motionErrors: [], __timelines: { m_lane: tween } });
  });

  it('can build every connector in the eight-node graph while still stopping runaway motion', () => {
    const graphHtml = getBlockTemplateHtml('graph-flow')!;
    const runawayHtml = '<template><div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"></div><script>while (true) {}</script></template>';
    const baseClip = { type: 'motion' as const, track: 'motion', start: 0, dur: 360, blockId: null, revision: 1, paramDefs: [], assets: {}, scope: 'overlay' as const };
    const nodeNames = 'One\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight';
    const plan = buildTimelinePlan({
      settings: { width: 1080, height: 1920, fps: 30 },
      tracks: [{ id: 'motion', kind: 'motion', name: 'Scenes', order: 0, muted: false, locked: false, gainDb: 0 }],
      clips: [
        { ...baseClip, id: 'graph', blockId: 'graph-flow', source: { hash: MOTION_HASH, ext: 'html', bytes: graphHtml.length }, params: { nodes: nodeNames }, paramDefs: [{ key: 'nodes', type: 'text', label: 'Nodes', default: nodeNames }] },
        { ...baseClip, id: 'runaway', start: 360, source: { hash: 'c'.repeat(40), ext: 'html', bytes: runawayHtml.length }, params: {} },
      ],
    });
    const compiled = compile(plan, {
      mode: 'preview', target: 'player', resolveMedia: () => '', resolveVendor: () => '',
      motionFragments: { [MOTION_HASH]: graphHtml, ['c'.repeat(40)]: runawayHtml },
    });
    const srcdoc = buildPlayerSrcdoc(compiled.html, 'tauri://localhost');
    const { parsedDoc, sandboxWin, tween } = runVmAndBridge(srcdoc, {
      ExecKit: { param: (key: string, fallback: unknown) => (key === 'nodes' ? nodeNames : fallback) },
    });

    expect(parsedDoc.querySelectorAll('#m_graph svg path')).toHaveLength(16);
    expect(sandboxWin).toMatchObject({
      __motionErrors: [{ compId: 'm_runaway', message: 'Motion step limit' }],
      __timelines: { m_graph: tween },
    });
  });

  it('concatenates multi-script motion blocks, executes unicode/regex/break/continue/new/destructuring, and records __motionErrors while resetting __execActiveComp', () => {
    const compiledHtml = `<!doctype html><html><head></head><body>
      <div id="m_c_multi"><span id="out"></span></div><div id="m_c_err"></div>
      <script>
        window.__hfVariablesByComp = Object.assign({}, window.__hfVariablesByComp || {}, {"m_c_multi":{"raw":"A\\u003cB\\r\\nskip\\r\\nkeep"},"m_c_err":{"x":1}});
        /*__exec_motion:m_c_multi__*/
        const raw = "A\\u003cB\\r\\nskip\\r\\nkeep";
        const [firstLine, ...restLines] = raw.split(/\\r?\\n/);
        const { a, b: alias = 7 } = { a: 3 };
        window.__partOne = { firstLine, restCount: restLines.length, sum: a + alias };
        /*__exec_motion_end__*/
        /*__exec_motion:m_c_multi__*/
        const seen = new Set(), lookup = new Map([["keep", 42]]), re = new RegExp("^A<B$"), picked = new Array(0);
        for (const ln of raw.split(/\\r?\\n/)) {
          if (ln === "skip") continue;
          seen.add(ln); picked.push(ln);
          if (picked.length >= 2) break;
        }
        let acc = 0;
        for (let i = 0; i < 5; i++) { if (i === 1) continue; if (i === 4) break; acc += i; }
        let w = 0;
        while (w < 5) { w += 1; if (w === 2) continue; if (w === 3) break; }
        let blockedFn = false;
        try { void new Function("return 1"); } catch (e) { blockedFn = true; }
        window.__partTwo = { hasFirst: re.test(window.__partOne.firstLine), kept: lookup.get(picked[1]), seenSize: seen.size, acc, w, blockedFn };
        window.__timelines["m_c_multi"] = gsap.timeline({ paused: true });
        /*__exec_motion_end__*/
        /*__exec_motion:m_c_err__*/
        throw new Error("boom in motion");
        /*__exec_motion_end__*/
      </script></body></html>`;

    const srcdoc = buildPlayerSrcdoc(compiledHtml, 'tauri://localhost');
    const { sandboxWin } = runVmAndBridge(srcdoc);
    expect(sandboxWin.__partOne).toEqual({ firstLine: 'A<B', restCount: 2, sum: 10 });
    expect(sandboxWin.__partTwo).toEqual({ hasFirst: true, kept: 42, seenSize: 2, acc: 5, w: 3, blockedFn: true });
    expect(sandboxWin.__execActiveComp).toBeNull();
    expect(sandboxWin.__motionErrors).toEqual([
      expect.objectContaining({ compId: 'm_c_err', message: expect.stringContaining('boom in motion') }),
    ]);
  });

  it('blocks dangerous DOM sinks in player-motion-vm while permitting safe div/span/svg/canvas, textContent, style, and setAttribute', () => {
    const compiledHtml = `<!doctype html><html><head></head><body>
      <div id="m_sink"><svg id="svg_host"></svg></div>
      <script>
        /*__exec_motion:m_sink__*/
        const host = document.getElementById("m_sink");
        const svg = document.getElementById("svg_host");
        const blocked = [];
        for (const tag of ["script", "iframe", "object", "embed", "link", "meta", "base"]) {
          try { document.createElement(tag); } catch { blocked.push("ce:" + tag); }
          try { document.createElementNS("http://www.w3.org/1999/xhtml", tag); } catch { blocked.push("ns:" + tag); }
        }
        const safeDiv = document.createElement("div");
        const safeCanvas = document.createElement("canvas");
        safeDiv.textContent = "Safe label";
        safeDiv.style.opacity = "0.8";
        safeDiv.setAttribute("data-ok", "1");
        host.appendChild(safeDiv);
        host.appendChild(safeCanvas);
        try { safeDiv.innerHTML = "<img src=x onerror=alert(1)>"; } catch { blocked.push("innerHTML"); }
        try { svg.innerHTML = "<path onload=\\"alert(1)\\" d=\\"M0 0\\"/>"; } catch { blocked.push("svgEvent"); }
        try { safeDiv.outerHTML = "<div>x</div>"; } catch { blocked.push("outerHTML"); }
        try { safeDiv.insertAdjacentHTML("beforeend", "<b>x</b>"); } catch { blocked.push("insertAdjacentHTML"); }
        try { safeDiv.setAttribute("onclick", "alert(1)"); } catch { blocked.push("setAttrOn"); }
        try { safeDiv.setAttribute("srcdoc", "<" + "script>1<" + "/script>"); } catch { blocked.push("setAttrSrcdoc"); }
        try { safeDiv.setAttribute("href", "javascript:alert(1)"); } catch { blocked.push("jsUrl"); }
        try { safeDiv.onclick = () => {}; } catch { blocked.push("propOn"); }
        try { window.location = "https://evil.example"; } catch { blocked.push("winLoc"); }
        const existingScript = document.querySelector("script");
        try { existingScript.textContent = "evil()"; } catch { blocked.push("mutateScript"); }
        window.__sinkReport = { blocked, winLocRead: window.location, docLocRead: document.location, text: safeDiv.textContent, attr: safeDiv.getAttribute("data-ok") };
        /*__exec_motion_end__*/
      </script></body></html>`;

    const srcdoc = buildPlayerSrcdoc(compiledHtml, 'http://127.0.0.1:5173');
    const { sandboxWin, parsedDoc } = runVmAndBridge(srcdoc);
    expect(parsedDoc.querySelector('#m_sink div')?.textContent).toBe('Safe label');
    expect(parsedDoc.querySelector('#m_sink canvas')).not.toBeNull();
    expect(sandboxWin.__sinkReport).toEqual({
      blocked: [
        'ce:script', 'ns:script', 'ce:iframe', 'ns:iframe', 'ce:object', 'ns:object',
        'ce:embed', 'ns:embed', 'ce:link', 'ns:link', 'ce:meta', 'ns:meta', 'ce:base', 'ns:base',
        'innerHTML', 'svgEvent', 'outerHTML', 'insertAdjacentHTML',
        'setAttrOn', 'setAttrSrcdoc', 'jsUrl', 'propOn', 'winLoc', 'mutateScript',
      ],
      winLocRead: undefined,
      docLocRead: undefined,
      text: 'Safe label',
      attr: '1',
    });
  });

  it('narrows wildcard localhost ports in CSP meta to cleanOrigin and strips whitespace-varied inline scripts', () => {
    const rawHtml = `<!doctype html><html><head>
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' exec-studio: tauri: http://127.0.0.1:* http://localhost:*; media-src 'self' exec-studio: http://127.0.0.1:* http://localhost:*">
    </head><body>
      <script type="module">window.__evilMod = 1;</script>
      <script type = "text/javascript">window.__evilJs = 1;</script>
      <script type = "application/json" id="keep-json">{"ok":true}</script>
      <script src = "http://127.0.0.1:5173/allowed.js"></script>
    </body></html>`;

    const { strippedHtml } = extractInlineTimelineSpec(rawHtml);
    expect(strippedHtml).not.toContain('__evilMod');
    expect(strippedHtml).not.toContain('__evilJs');
    expect(strippedHtml).toContain('id="keep-json"');
    expect(strippedHtml).toContain('http://127.0.0.1:5173/allowed.js');

    const srcdoc = buildPlayerSrcdoc(rawHtml, 'http://127.0.0.1:5173');
    expect(srcdoc).not.toContain('127.0.0.1:*');
    expect(srcdoc).not.toContain('localhost:*');
    expect(srcdoc).toContain('http://127.0.0.1:5173');
  });

  it('normalizes >1.0 clip/track gain envelopes proportionally in player-frame-bridge without silencing WebAudio', () => {
    const html = `<!doctype html><html><head></head><body>
      <audio id="c_voice" data-volume="1" data-automation='{"version":1,"lanes":[{"target":"volume","points":[{"t":0,"v":2},{"t":2,"v":1}]}]}' src="exec-studio://p/a.mp3"></audio>
      <audio id="c_music" data-volume="1" data-automation='{"version":1,"lanes":[{"target":"volume","points":[{"t":0,"v":1},{"t":2,"v":0.5}]}]}' src="exec-studio://p/b.mp3"></audio>
    </body></html>`;
    const { parsedDoc } = runVmAndBridge(buildPlayerSrcdoc(html, 'tauri://localhost'));
    const voiceAuto = JSON.parse(parsedDoc.getElementById('c_voice')!.getAttribute('data-automation')!);
    const musicAuto = JSON.parse(parsedDoc.getElementById('c_music')!.getAttribute('data-automation')!);
    expect(voiceAuto.lanes[0].points).toEqual([{ t: 0, v: 1 }, { t: 2, v: 0.5 }]);
    expect(musicAuto.lanes[0].points).toEqual([{ t: 0, v: 0.5 }, { t: 2, v: 0.25 }]);
  });

  it('supports optional calls and computed members, resets step budget per callback invocation, and preserves window security blocks', () => {
    const compiledHtml = `<!doctype html><html><head></head><body>
      <div id="m_opt"></div>
      <script>
        window.__hfVariablesByComp = Object.assign({}, window.__hfVariablesByComp || {}, {"m_opt":{"title":"Hello"}});
        /*__exec_motion:m_opt__*/
        const definedVars = window.__hyperframes?.getVariables?.();
        const missingCall = window.__missingObj?.missingFn?.();
        const missingIdx = window.__missingObj?.["key"];
        const presentIdx = definedVars?.["title"];
        let ticks = 0;
        window.__onSeek = (n) => {
          let s = 0;
          for (let i = 0; i < 40; i++) s += i + n;
          ticks += 1;
          return s;
        };
        window.__runawayCb = () => { while (true) {} };
        window.__optReport = {
          title: definedVars?.title,
          missingCall,
          missingIdx,
          presentIdx,
          parentRead: window.parent,
          storageRead: window.localStorage,
          evalRead: window.eval,
        };
        /*__exec_motion_end__*/
      </script></body></html>`;
    const { sandboxWin } = runVmAndBridge(buildPlayerSrcdoc(compiledHtml, 'tauri://localhost'));
    expect(sandboxWin.__optReport).toEqual({
      title: 'Hello',
      missingCall: undefined,
      missingIdx: undefined,
      presentIdx: 'Hello',
      parentRead: undefined,
      storageRead: undefined,
      evalRead: undefined,
    });
    const onSeek = sandboxWin.__onSeek as (n: number) => number;
    for (let i = 0; i < 250; i += 1) {
      expect(onSeek(i)).toBeGreaterThan(0);
    }
    expect(() => (sandboxWin.__runawayCb as () => void)()).toThrow('Motion step limit');
  });
  it('copies object spread into literals like the validator accepts, skipping prototype-bearing keys', () => {
    const compiledHtml = `<!doctype html><html><head></head><body><div id="m_spread"></div>
      <script>
        /*__exec_motion:m_spread__*/
        const base = { a: 1, b: 2 }, extra = { b: 3, ["__proto__"]: { polluted: true } };
        const merged = { ...base, ...extra, c: 4, ...null, ...(base.a ? { d: 5 } : {}), ...[9] }, grouped = { ...{ x: 1 }, ..."hi" };
        window.__spread = { keys: Object.keys(merged).join(","), grouped: Object.keys(grouped).join(","), b: merged.b, inherited: merged.polluted === undefined };
        /*__exec_motion_end__*/
      </script></body></html>`;
    const { sandboxWin } = runVmAndBridge(buildPlayerSrcdoc(compiledHtml, 'tauri://localhost'));
    expect(sandboxWin.__spread).toEqual({ keys: '0,a,b,c,d', grouped: '0,1,x', b: 3, inherited: true });
  });
});
