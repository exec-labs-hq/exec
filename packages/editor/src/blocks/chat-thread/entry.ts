import type { BlockDefinition } from '../types.js';

export const CHAT_THREAD_BLOCK: BlockDefinition = {
  meta: {
    id: 'chat-thread',
    name: 'Assistant Chat',
    family: 'ui',
    blurb: 'A chat window where a question lands and the assistant thinks, then answers with source chips.',
    defaultMs: 10000,
    minMs: 5000,
    maxMs: 30000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'title', type: 'text', label: 'Window title', default: 'Assistant' },
      { key: 'messages', type: 'text', label: 'Messages (you: ... or ai: ... | Source, Source)', default: 'you: Who owns the Q3 launch?\nai: Maya Chen owns it. The plan was updated yesterday and is on track for June 12. | Docs, Slack, Jira' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#7c5cff' },
    ],
    assets: [],
    origin: 'exec',
    license: 'original',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden;
      font-family: var(--brand-font, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); }
    #root *, #root *::before, #root *::after { box-sizing: border-box; }
    .stage { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
    .win { position: relative; overflow: hidden; background: #ffffff; color: #1d1636; display: flex; flex-direction: column;
      box-shadow: 0 30px 80px rgba(60, 40, 140, 0.22), 0 4px 14px rgba(60, 40, 140, 0.1); will-change: transform, opacity; }
    .head { flex: none; display: flex; align-items: center; border-bottom: 1px solid rgba(29, 22, 54, 0.08); }
    .dot { flex: none; border-radius: 50%; background: var(--p-accent, #7c5cff); }
    .title { font-weight: 700; letter-spacing: -0.01em; }
    .feed { flex: 1; display: flex; flex-direction: column; justify-content: flex-start; }
    .row { display: flex; flex-direction: column; will-change: transform, opacity; }
    .row.you { align-items: flex-end; }
    .row.ai { align-items: flex-start; }
    .bubble { position: relative; font-weight: 500; line-height: 1.38; letter-spacing: -0.005em; }
    .you .bubble { background: var(--p-accent, #7c5cff); color: #ffffff; }
    .ai .bubble { background: #f3f0fb; color: #1d1636; }
    .w { display: inline; }
    .dots { position: absolute; display: flex; align-items: center; }
    .dots i { display: block; border-radius: 50%; background: var(--p-accent, #7c5cff); opacity: 0.45; }
    .chips { display: flex; flex-wrap: wrap; }
    .chip { display: flex; align-items: center; background: #ffffff; color: #4b3f77; font-weight: 600;
      border: 1px solid rgba(124, 92, 255, 0.28); }
    .chip b { display: block; border-radius: 50%; background: var(--p-accent, #7c5cff); }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="win" class="win"><div id="head" class="head"><span id="hd" class="dot"></span><span id="title" class="title"></span></div><div id="feed" class="feed"></div></div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 10) || 10;
    var portrait = H > W;
    var u = Math.min(W, H) / 1080;

    var titleText = String(ExecKit.param('title', 'Assistant'));
    var script = String(ExecKit.param('messages', 'you: Who owns the Q3 launch?\\nai: Maya Chen owns it. The plan was updated yesterday and is on track for June 12. | Docs, Slack, Jira'));
    var accent = String(ExecKit.param('accent', '#7c5cff'));

    var win = document.getElementById('win');
    var head = document.getElementById('head');
    var feed = document.getElementById('feed');
    win.style.setProperty('--p-accent', accent);
    document.getElementById('title').textContent = titleText;

    var msgs = script.split('\\n').map(function (line) {
      var m = line.match(/^\\s*(you|ai)\\s*:\\s*(.+)$/i);
      if (!m) return null;
      var parts = m[2].split('|');
      var sources = (parts[1] || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 4);
      return { who: m[1].toLowerCase(), text: parts[0].trim(), sources: sources };
    }).filter(Boolean).slice(0, 6);
    if (!msgs.length) msgs = [{ who: 'you', text: 'Hello', sources: [] }];

    var winW = Math.round(portrait ? W * 0.9 : Math.min(W * 0.62, 1200 * u));
    var pad = Math.round(36 * u);
    win.style.width = winW + 'px';
    win.style.borderRadius = Math.round(34 * u) + 'px';
    head.style.height = Math.round(88 * u) + 'px';
    head.style.padding = '0 ' + pad + 'px';
    var hd = document.getElementById('hd');
    hd.style.width = hd.style.height = Math.round(22 * u) + 'px';
    hd.style.marginRight = Math.round(16 * u) + 'px';
    document.getElementById('title').style.fontSize = Math.round(30 * u) + 'px';
    feed.style.padding = Math.round(34 * u) + 'px ' + pad + 'px ' + Math.round(14 * u) + 'px';

    var rows = [];
    msgs.forEach(function (m, i) {
      var row = document.createElement('div');
      row.className = 'row ' + m.who;
      row.style.marginBottom = Math.round(22 * u) + 'px';
      var bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.style.maxWidth = '82%';
      bubble.style.fontSize = Math.round(34 * u) + 'px';
      bubble.style.padding = Math.round(20 * u) + 'px ' + Math.round(28 * u) + 'px';
      bubble.style.borderRadius = Math.round(30 * u) + 'px';
      var words = m.text.split(/\\s+/);
      var wordEls = words.map(function (w, k) {
        var s = document.createElement('span');
        s.className = 'w';
        s.textContent = w + (k < words.length - 1 ? ' ' : '');
        bubble.appendChild(s);
        return s;
      });
      var dots = [];
      if (m.who === 'ai') {
        var holder = document.createElement('div');
        holder.className = 'dots';
        holder.style.left = Math.round(28 * u) + 'px';
        holder.style.top = '50%';
        holder.style.marginTop = -Math.round(7 * u) + 'px';
        for (var d = 0; d < 3; d += 1) {
          var dd = document.createElement('i');
          dd.style.width = dd.style.height = Math.round(14 * u) + 'px';
          dd.style.marginRight = Math.round(8 * u) + 'px';
          holder.appendChild(dd);
          dots.push(dd);
        }
        bubble.appendChild(holder);
      }
      row.appendChild(bubble);
      var chipEls = [];
      if (m.sources.length) {
        var chips = document.createElement('div');
        chips.className = 'chips';
        chips.style.marginTop = Math.round(12 * u) + 'px';
        m.sources.forEach(function (label) {
          var chip = document.createElement('span');
          chip.className = 'chip';
          chip.style.fontSize = Math.round(23 * u) + 'px';
          chip.style.padding = Math.round(8 * u) + 'px ' + Math.round(16 * u) + 'px';
          chip.style.borderRadius = Math.round(24 * u) + 'px';
          chip.style.marginRight = Math.round(10 * u) + 'px';
          var b = document.createElement('b');
          b.style.width = b.style.height = Math.round(12 * u) + 'px';
          b.style.marginRight = Math.round(9 * u) + 'px';
          chip.appendChild(b);
          chip.appendChild(document.createTextNode(label));
          chips.appendChild(chip);
          chipEls.push(chip);
        });
        row.appendChild(chips);
      }
      feed.appendChild(row);
      rows.push({ row: row, bubble: bubble, words: wordEls, dots: dots, chips: chipEls, who: m.who });
    });

    // One schedule, scaled so the whole exchange always fits inside the clip.
    var plan = [], cursor = 0.55;
    rows.forEach(function (r) {
      var think = r.who === 'ai' ? 0.9 : 0;
      var read = Math.max(0.5, r.words.length * 0.075);
      plan.push({ at: cursor, think: think, read: read });
      cursor += 0.35 + think + read + (r.chips.length ? 0.45 : 0) + 0.4;
    });
    var fit = Math.min(1, (clipDur - 0.6) / Math.max(0.1, cursor));

    gsap.set(win, { y: Math.round(40 * u), opacity: 0 });
    tl.to(win, { y: 0, opacity: 1, duration: 0.5, ease: 'power3.out' }, 0.05);
    rows.forEach(function (r, i) {
      var p = plan[i], at = p.at * fit;
      gsap.set(r.row, { opacity: 0, y: Math.round(24 * u) });
      gsap.set(r.words, { opacity: 0 });
      gsap.set(r.chips, { opacity: 0, y: Math.round(10 * u) });
      tl.to(r.row, { opacity: 1, y: 0, duration: 0.4, ease: 'power3.out' }, at);
      var readAt = at + 0.3 + p.think * fit;
      if (r.dots.length) {
        r.dots.forEach(function (dot, k) {
          tl.fromTo(dot, { y: 0, opacity: 0.4 }, { y: -Math.round(8 * u), opacity: 1, duration: 0.28, ease: 'sine.inOut', yoyo: true, repeat: 2 }, at + 0.3 + k * 0.12);
          tl.to(dot, { opacity: 0, duration: 0.15 }, readAt - 0.05);
        });
      }
      var per = (p.read * fit) / Math.max(1, r.words.length);
      r.words.forEach(function (w, k) {
        tl.to(w, { opacity: 1, duration: 0.12, ease: 'none' }, readAt + k * per);
      });
      r.chips.forEach(function (chip, k) {
        tl.to(chip, { opacity: 1, y: 0, duration: 0.35, ease: 'power3.out' }, readAt + p.read * fit + 0.1 + k * 0.12);
      });
    });

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
