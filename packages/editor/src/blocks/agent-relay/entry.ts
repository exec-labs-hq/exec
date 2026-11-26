import type { BlockDefinition } from '../types.js';
import { RELAY_BOX as BOX, RELAY_HEIGHT, RELAY_ORIGIN, RELAY_WIDTH } from './layout.js';

export const AGENT_RELAY_BLOCK: BlockDefinition = {
  meta: {
    id: 'agent-relay', name: 'Agent Relay', family: 'ui',
    blurb: 'Link three sessions to a shared board, open an approval, and return to the updated overview.',
    defaultMs: 4000, minMs: 2500, maxMs: 12000, aspects: ['16:9'], scope: 'full',
    params: [
      { key: 'phase', type: 'enum', label: 'Scene', default: 'scatter', options: ['scatter', 'gather', 'focus', 'resolve'] },
      { key: 'headline', type: 'text', label: 'Headline', default: 'Parallel by design.' },
      { key: 'subtitle', type: 'text', label: 'Subtitle', default: 'Three sessions, each on a different track.' },
      { key: 'needs_input', type: 'text', label: 'Task awaiting approval', default: 'Release launch docs' },
      { key: 'working', type: 'text', label: 'Task in progress', default: 'Index design tokens' },
      { key: 'completed', type: 'text', label: 'Completed task', default: 'Check the build' },
      { key: 'approval', type: 'text', label: 'Approval response', default: 'Approve draft' },
      { key: 'accent', type: 'color', label: 'Signal color', default: '#d5f97a' },
    ],
    assets: [], origin: 'exec', license: 'Apache-2.0', previewPending: false,
  },
  html: `<template>
  <style>
    #root { position:absolute; inset:0; overflow:hidden; color:#f2f4fe; background:#0b1021; --p-accent:#d5f97a; }
    #root * { box-sizing:border-box; }
    [data-relay-layer] { visibility:hidden; }
    #stage { position:absolute; top:50%; left:50%; width:${RELAY_WIDTH}px; height:${RELAY_HEIGHT}px; overflow:hidden; isolation:isolate;
      font-family:Arial,Helvetica,sans-serif; background:radial-gradient(ellipse at 55% 59%, #21274d 0%, #10162d 53%, #0b1021 85%); }
    .grid { position:absolute; inset:0; pointer-events:none;
      background-image:radial-gradient(circle,#a1aed733 1px,transparent 1.5px); background-size:24px 24px;
      mask-image:radial-gradient(ellipse at 52% 61%,#000 15%,transparent 72%); }
    .mono { font-family:ui-monospace,Menlo,Consolas,monospace; }
    .top { position:absolute; top:${BOX.header.y}px; left:${BOX.header.x}px; width:${BOX.header.width}px; display:flex; align-items:center;
      justify-content:space-between; color:#9faacf; font-size:14px; letter-spacing:1.8px; }
    .identity { display:flex; align-items:center; gap:13px; color:#f2f4fe; }
    .mark { display:flex; gap:3px; align-items:center; width:27px; height:24px; transform:skewX(-18deg); }
    .mark i { display:block; background:var(--p-accent); width:5px; height:17px; border-radius:1px; }
    .mark i:nth-child(2) { height:24px; }
    .mark i:nth-child(3) { height:12px; }
    .title { position:absolute; left:${BOX.headline.x}px; width:${BOX.headline.width}px; margin:0; }
    h1.title { top:${BOX.headline.y}px; font-size:61px; letter-spacing:-3.8px; font-weight:700; line-height:1.08; }
    p.title { top:${BOX.subtitle.y}px; color:#aab5d1; font-size:19px; letter-spacing:-.22px; }
    .one-line { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .terminal { position:absolute; width:${BOX.docs.width}px; height:${BOX.docs.height}px; display:flex; flex-direction:column;
      background:linear-gradient(125deg,#20294a,#151b34); border:1px solid #6f7dad72;
      border-radius:15px; overflow:hidden; box-shadow:0 18px 37px #070c23b0; }
    .term-head { display:flex; justify-content:space-between; align-items:center; padding:11px 15px;
      border-bottom:1px solid #6474a354; color:#b7c4e5; font-size:12px; }
    .dots { display:flex; gap:5px; }
    .dots i { width:5px; height:5px; background:#7d8bab; border-radius:50%; }
    .term-body { padding:15px 16px; font-size:14px; line-height:1.4; }
    .term-body b { display:block; font-weight:600; }
    .term-body span { color:#91a1c9; display:block; margin-top:10px; font-size:12px; }
    .term-body span::before { content:'›'; color:var(--p-accent); margin-right:7px; }
    #docs { left:${BOX.docs.x}px; top:${BOX.docs.y}px; }
    #design { left:${BOX.design.x}px; top:${BOX.design.y}px; }
    #verification { left:${BOX.verification.x}px; top:${BOX.verification.y}px; }
    .signal { position:absolute; left:${BOX.signal.x}px; top:${BOX.signal.y}px; width:${BOX.signal.width}px; height:${BOX.signal.height}px; display:grid; place-items:center;
      border:1px solid #8e9ed865; border-radius:50%; box-shadow:0 0 0 16px #7b8fca13, 0 0 0 36px #7b8fca0b; }
    .signal b { width:27px; height:27px; border-radius:7px; background:var(--p-accent);
      box-shadow:0 0 28px var(--p-accent); transform:rotate(45deg); }
    .line { position:absolute; top:${RELAY_ORIGIN.y - 1}px; left:${RELAY_ORIGIN.x}px; height:2px; color:var(--p-accent); opacity:0; }
    .line i { display:block; width:100%; height:100%; transform-origin:left center; border-radius:2px;
      background:linear-gradient(90deg,transparent,currentColor 70%); box-shadow:0 0 11px currentColor; }
    .line i::after { content:''; position:absolute; right:0; top:-3px; width:8px; height:8px; border-radius:50%; background:currentColor; }
    .board { position:absolute; left:${BOX.board.x}px; top:${BOX.board.y}px; width:${BOX.board.width}px; padding:21px;
      background:linear-gradient(145deg,#1e2949,#121a32); border:1px solid #65739d9e; border-radius:21px;
      box-shadow:0 24px 62px #070b22cf; transform-origin:top left; }
    .board-head { display:flex; align-items:center; justify-content:space-between; padding:3px 5px 17px; }
    .board-head strong { font-size:22px; letter-spacing:-.45px; }
    .board-head span { color:#a0afd6; font-size:12px; letter-spacing:1.1px; }
    .row { display:grid; grid-template-columns:15px 1fr auto; align-items:center; gap:14px; min-height:64px;
      border:1px solid #62739a4c; border-radius:10px; padding:0 15px; margin-top:8px; background:#28345776; }
    .row strong { font-size:18px; letter-spacing:-.24px; }
    .row em { font-style:normal; color:var(--status); font-size:12px; padding:5px 8px; border:1px solid currentColor; border-radius:5px; }
    .row i { display:block; width:8px; height:8px; border-radius:50%; background:var(--status); }
    .need { --status:#ffd095; }
    .work { --status:#b4bdff; }
    .done { --status:var(--p-accent); }
    .detail { position:absolute; top:${BOX.detail.y}px; left:${BOX.detail.x}px; width:${BOX.detail.width}px; min-height:${BOX.detail.height}px; padding:27px 28px;
      background:linear-gradient(125deg,#4b5b8a,#252e51); border:1px solid #7182b8; border-radius:20px;
      box-shadow:0 24px 56px #080c22c9; }
    .detail-label { margin:0; font-size:12px; color:#d9e3ff; letter-spacing:1.7px; }
    .detail h2 { font-size:30px; letter-spacing:-.65px; margin:25px 0 10px; }
    .detail-copy { color:#d1daf2; font-size:16px; line-height:1.45; margin:0 0 25px; max-width:32ch; }
    .action { display:inline-block; padding:12px 15px; background:var(--p-accent); color:#101520;
      border-radius:8px; font-size:16px; font-weight:bold; max-width:100%; }
    .footer { position:absolute; left:${BOX.footer.x}px; top:${BOX.footer.y}px; width:${BOX.footer.width}px; border-top:1px solid #56658a70;
      padding-top:17px; display:flex; justify-content:space-between; color:#9faacf; font-size:12px; letter-spacing:1.5px; }
    .footer b { color:var(--p-accent); font-weight:400; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage">
      <div class="grid"></div>
      <header id="header" data-relay-layer class="top mono"><span class="identity"><span class="mark"><i></i><i></i><i></i></span>EXEC / AGENT RELAY</span><span>SESSION CONTROL</span></header>
      <h1 id="headline" data-relay-layer class="title one-line"></h1>
      <p id="subtitle" data-relay-layer class="title one-line"></p>
      <div id="signal" data-relay-layer class="signal"><b></b></div>
      <div class="line"><i></i></div><div class="line"><i></i></div><div class="line"><i></i></div>
      <div id="docs" data-relay-layer class="terminal mono"><div class="term-head"><span>DOCS / SHELL</span><span class="dots"><i></i><i></i><i></i></span></div><div class="term-body"><b class="task0 one-line"></b><span>Awaiting approval</span></div></div>
      <div id="design" data-relay-layer class="terminal mono"><div class="term-head"><span>DESIGN / SHELL</span><span class="dots"><i></i><i></i><i></i></span></div><div class="term-body"><b class="task1 one-line"></b><span>Indexing files</span></div></div>
      <div id="verification" data-relay-layer class="terminal mono"><div class="term-head"><span>VERIFICATION / SHELL</span><span class="dots"><i></i><i></i><i></i></span></div><div class="term-body"><b class="task2 one-line"></b><span>Checks passed</span></div></div>
      <section id="board" data-relay-layer class="board">
        <div class="board-head"><strong>Relay board</strong><span class="mono">03 SESSIONS</span></div>
        <div id="request" class="row need"><i></i><strong class="task0 one-line"></strong><em id="status" class="mono">Needs input</em></div>
        <div class="row work"><i></i><strong class="task1 one-line"></strong><em class="mono">Working</em></div>
        <div class="row done"><i></i><strong class="task2 one-line"></strong><em class="mono">Completed</em></div>
      </section>
      <section id="detail" data-relay-layer class="detail">
        <p class="detail-label mono">REVIEW REQUEST</p><h2 class="task0 one-line"></h2>
        <p class="detail-copy">The draft is ready. Review the work and approve it for the team.</p>
        <span id="action" class="action one-line"></span>
      </section>
      <div id="footer" data-relay-layer class="footer mono"><span id="chapter"></span><b>WORKSPACE / LIVE</b></div>
    </div>
  </div>
  <script>
    const root = document.getElementById('root');
    const stage = document.getElementById('stage');
    const duration = Number(root.getAttribute('data-scene-duration') || root.getAttribute('data-duration')) || 4;
    const scale = Math.min((Number(root.getAttribute('data-width')) || ${RELAY_WIDTH}) / ${RELAY_WIDTH}, (Number(root.getAttribute('data-height')) || ${RELAY_HEIGHT}) / ${RELAY_HEIGHT});
    stage.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
    root.style.setProperty('--p-accent', String(ExecKit.param('accent', '#d5f97a')));
    const chapter = String(ExecKit.param('phase', 'scatter'));
    const labels = { scatter: '01 / PARALLEL SESSIONS', gather: '02 / CONNECT', focus: '03 / REVIEW', resolve: '04 / RESOLVE' };
    document.getElementById('chapter').textContent = labels[chapter];
    document.getElementById('headline').textContent = String(ExecKit.param('headline', 'Parallel by design.'));
    document.getElementById('subtitle').textContent = String(ExecKit.param('subtitle', 'Three sessions, each on a different track.'));
    const tasks = [ExecKit.param('needs_input', 'Release launch docs'), ExecKit.param('working', 'Index design tokens'), ExecKit.param('completed', 'Check the build')];
    tasks.forEach((task, index) => root.querySelectorAll('.task' + index).forEach(el => { el.textContent = String(task); }));

    const request = document.getElementById('request');
    const status = document.getElementById('status');
    const action = document.getElementById('action');
    const tl = gsap.timeline({ paused: true });
    action.textContent = String(ExecKit.param('approval', 'Approve draft'));

    if (chapter === 'gather') {
      const cards = root.querySelectorAll('.terminal');
      const lines = root.querySelectorAll('.line');
      cards.forEach((card, i) => {
        const dx = card.offsetLeft + card.offsetWidth / 2 - ${RELAY_ORIGIN.x};
        const dy = card.offsetTop + card.offsetHeight / 2 - ${RELAY_ORIGIN.y};
        const line = lines[i];
        const beam = line.firstElementChild;
        line.style.width = Math.sqrt(dx * dx + dy * dy) + 'px';
        line.style.transformOrigin = 'left center';
        line.style.transform = 'rotate(' + Math.atan2(dy, dx) + 'rad)';
        const at = duration * (0.045 + i * 0.115);
        const pullAt = at + duration * 0.105;
        const pull = duration * 0.24;
        tl.set(line, { opacity: 1 }, at);
        tl.fromTo(beam, { scaleX: 0 }, { scaleX: 1, duration: duration * 0.105, ease: 'power2.out' }, at);
        tl.to(beam, { scaleX: 0, duration: pull, ease: 'power3.inOut' }, pullAt);
      });
    } else if (chapter === 'focus') {
      tl.to(request, { borderColor: '#ffd095', duration: duration * 0.16 }, duration * 0.13);
    } else if (chapter === 'resolve') {
      gsap.set(request, { borderColor: '#ffd095' });
      tl.to(action, { scale: 0.94, duration: duration * 0.07, ease: 'power2.out' }, duration * 0.14);
      tl.to(action, { scale: 1, duration: duration * 0.1, ease: 'back.out(1.8)' }, duration * 0.21);
      tl.set(status, { innerText: 'Completed', color: 'var(--p-accent)' }, duration * 0.59);
      tl.set(request.querySelector('i'), { backgroundColor: 'var(--p-accent)' }, duration * 0.59);
      tl.to(request, { borderColor: 'var(--p-accent)', duration: duration * 0.18 }, duration * 0.57);
    }
    tl.to({}, { duration: duration }, 0);
    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
