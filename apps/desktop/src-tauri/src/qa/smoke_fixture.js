(() => {
  if (document.getElementById('exec-qa-smoke')) return;
  const panel = document.createElement('section');
  panel.id = 'exec-qa-smoke';
  panel.setAttribute('aria-label', 'Isolated QA input smoke test');
  panel.style.cssText = [
    'position:fixed', 'top:32px', 'left:32px', 'z-index:2147483647',
    'width:300px', 'padding:16px', 'display:grid', 'gap:12px',
    'background:var(--background)', 'color:var(--foreground)',
    'border:1px solid var(--border)', 'border-radius:var(--radius-card)',
    'font:14px -apple-system,BlinkMacSystemFont,sans-serif'
  ].join(';');
  const title = document.createElement('strong');
  title.textContent = 'Isolated QA smoke test';
  const events = document.createElement('span');
  events.textContent = 'Events: none';
  const button = document.createElement('button');
  button.textContent = 'Click me';
  button.style.cssText = 'height:36px;border:1px solid var(--border);color:var(--foreground);background:var(--card);';
  button.addEventListener('click', () => {
    button.textContent = 'Clicked';
  });
  const leak = { blocks: [], timer: null };
  window.__execQaMemoryLeak = leak;
  const leakButton = document.createElement('button');
  leakButton.textContent = 'Retain 96 MiB';
  leakButton.style.cssText = button.style.cssText;
  leakButton.addEventListener('click', () => {
    if (leak.timer !== null || leak.blocks.length > 0) return;
    leak.timer = window.setInterval(() => {
      const block = new Uint8Array(4 * 1024 * 1024);
      block.fill(0xa5);
      leak.blocks.push(block);
      leakButton.textContent = `Retained ${leak.blocks.length * 4} MiB`;
      if (leak.blocks.length === 24) {
        window.clearInterval(leak.timer);
        leak.timer = null;
      }
    }, 100);
  });
  for (const eventName of ['mousemove', 'mousedown', 'mouseup', 'click', 'keydown', 'input', 'wheel']) {
    panel.addEventListener(eventName, () => { events.textContent = `Events: ${eventName}`; }, true);
  }
  const input = document.createElement('input');
  input.setAttribute('aria-label', 'QA text input');
  input.placeholder = 'Type qa-test';
  input.style.cssText = 'height:36px;color:var(--foreground);background:var(--card);border:1px solid var(--border);';
  const scroll = document.createElement('div');
  scroll.setAttribute('aria-label', 'QA scroll area');
  scroll.style.cssText = 'height:90px;overflow:auto;border:1px solid var(--border);';
  const filler = document.createElement('div');
  filler.style.height = '300px';
  filler.textContent = 'Scroll me';
  const bottom = document.createElement('div');
  bottom.textContent = 'Bottom reached';
  scroll.append(filler, bottom);
  panel.append(title, button, leakButton, input, scroll, events);
  document.body.append(panel);
})();
