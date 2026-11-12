// Shared browser branding; development retains its existing HTML and button script.
pub(super) const WORDMARK_PNG: &[u8] =
    include_bytes!("../../../../../services/api/internal/http/auth-completion/exec-wordmark.png");
pub(super) const CONTINUATION_STYLES: &str =
    include_str!("../../../../../services/api/internal/http/auth-completion/exec.css");

pub(super) const CONTINUATION_SCRIPT: &str = r#"const button = document.getElementById('open');
const status = document.getElementById('status');
const account = document.getElementById('account');
const completed = document.body.dataset.result === 'success';

window.name = 'exec_auth_continuation';
if (window.history && window.history.replaceState) {
  window.history.replaceState({}, document.title, '/auth/continue');
}

async function syncAccount(attempts = 20) {
  if (!completed || !account) return;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch('/auth/continue', {
        cache: 'no-store',
        headers: { 'X-Exec-Action': 'session' }
      });
      if (response.ok) {
        const data = await response.json();
        if (data && typeof data.email === 'string' && data.email.trim()) {
          account.textContent = `Signed in as ${data.email.trim()}`;
          account.hidden = false;
          return;
        }
      }
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

void syncAccount();

button.addEventListener('click', async () => {
  button.disabled = true;
  button.textContent = 'Opening Exec...';
  try {
    await fetch('/auth/continue', {
      cache: 'no-store',
      headers: { 'X-Exec-Action': 'open' }
    });
    window.close();
    setTimeout(() => {
      status.textContent = completed
        ? 'Exec is ready in the desktop app. You can close this tab.'
        : 'Exec is open. Start a new sign-in attempt there.';
      button.textContent = 'Open the desktop app';
      button.disabled = false;
    }, 500);
  } catch {
    status.textContent = 'Exec could not be opened. Return to the app and try again.';
    button.textContent = 'Try again';
    button.disabled = false;
  }
});"#;

pub(super) const CONTINUATION_HTML: &str = r##"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Continue to Exec</title>
<link rel="icon" href="/auth/exec-wordmark.png">
<link rel="stylesheet" href="/auth/exec.css">
<script src="/auth/continue.js" defer></script>
</head>
<body data-result="success">
<svg class="bg-grain" aria-hidden="true">
  <filter id="exec-grain">
    <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/>
    <feColorMatrix type="matrix" values="0 0 0 0 0.65  0 0 0 0 0.58  0 0 0 0 0.78  0 0 0 0.055 0"/>
  </filter>
  <rect width="100%" height="100%" filter="url(#exec-grain)"/>
</svg>
<header class="topbar">
  <div class="brand-mark" aria-label="Exec">
    <svg viewBox="0 0 34 25" aria-hidden="true">
      <rect fill="#ededed" width="34" height="25" rx="12.5"/>
      <g fill="#07050b" stroke="#07050b">
        <line x1="10" y1="12.5" x2="24" y2="12.5" stroke-width="1.6" stroke-linecap="round"/>
        <circle cx="10" cy="12.5" r="3" stroke="none"/>
        <circle cx="24" cy="12.5" r="3" stroke="none"/>
      </g>
    </svg>
  </div>
</header>
<main>
  <div class="wordmark"><img src="/auth/exec-wordmark.png" alt="Exec"></div>
  <div class="copy">
    <h1>You're signed in</h1>
    <p id="status">Exec is ready in the desktop app. You can close this tab.</p>
  </div>
  <button id="open" type="button">Open the desktop app</button>
  <p id="account" class="account" hidden></p>
</main>
</body>
</html>"##;

pub(super) const FAILURE_HTML: &str = r##"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Sign-in needs another try</title>
<link rel="icon" href="/auth/exec-wordmark.png">
<link rel="stylesheet" href="/auth/exec.css">
<script src="/auth/continue.js" defer></script>
</head>
<body data-result="failure">
<svg class="bg-grain" aria-hidden="true">
  <filter id="exec-grain">
    <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/>
    <feColorMatrix type="matrix" values="0 0 0 0 0.65  0 0 0 0 0.58  0 0 0 0 0.78  0 0 0 0.055 0"/>
  </filter>
  <rect width="100%" height="100%" filter="url(#exec-grain)"/>
</svg>
<header class="topbar">
  <div class="brand-mark" aria-label="Exec">
    <svg viewBox="0 0 34 25" aria-hidden="true">
      <rect fill="#ededed" width="34" height="25" rx="12.5"/>
      <g fill="#07050b" stroke="#07050b">
        <line x1="10" y1="12.5" x2="24" y2="12.5" stroke-width="1.6" stroke-linecap="round"/>
        <circle cx="10" cy="12.5" r="3" stroke="none"/>
        <circle cx="24" cy="12.5" r="3" stroke="none"/>
      </g>
    </svg>
  </div>
</header>
<main>
  <div class="wordmark"><img src="/auth/exec-wordmark.png" alt="Exec"></div>
  <div class="copy">
    <h1>Let's try that again</h1>
    <p id="status">That sign-in attempt did not finish. Open Exec to start a fresh attempt.</p>
  </div>
  <button id="open" type="button">Open the desktop app</button>
</main>
</body>
</html>"##;
