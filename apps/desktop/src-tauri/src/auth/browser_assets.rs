// Shared browser branding; development retains its existing HTML and button script.
pub(super) const WORDMARK_PNG: &[u8] =
    include_bytes!("../../../../../services/api/internal/http/auth-completion/exec-wordmark.png");
pub(super) const CONTINUATION_STYLES: &str =
    include_str!("../../../../../services/api/internal/http/auth-completion/exec.css");

pub(super) const CONTINUATION_SCRIPT: &str = r#"const button = document.getElementById('open');
const status = document.getElementById('status');
const completed = document.body.dataset.result === 'success';

window.name = 'exec_auth_continuation';
if (window.history && window.history.replaceState) {
  window.history.replaceState({}, document.title, '/auth/continue');
}

button.addEventListener('click', async () => {
  button.disabled = true;
  button.textContent = 'Opening Exec…';
  try {
    await fetch('/auth/continue', {
      cache: 'no-store',
      headers: { 'X-Exec-Action': 'open' }
    });
    window.close();
    setTimeout(() => {
      status.textContent = completed
        ? 'Exec is open. You can safely close this tab.'
        : 'Exec is open. Start a new sign-in attempt there.';
      button.textContent = 'Open Exec';
      button.disabled = false;
    }, 500);
  } catch {
    status.textContent = 'Exec could not be opened. Return to the app and try again.';
    button.textContent = 'Try again';
    button.disabled = false;
  }
});"#;

pub(super) const CONTINUATION_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Continue to Exec</title>
<link rel="stylesheet" href="/auth/exec.css">
<script src="/auth/continue.js" defer></script>
</head>
<body data-result="success">
<main>
<div class="wordmark"><img src="/auth/exec-wordmark.png" alt="Exec"></div>
<div class="copy">
  <h1>You're signed in</h1>
  <p id="status">Exec is ready. You can safely close this tab.</p>
</div>
<button id="open" type="button">Open Exec</button>
</main>
</body>
</html>"#;

pub(super) const FAILURE_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Sign-in needs another try</title>
<link rel="stylesheet" href="/auth/exec.css">
<script src="/auth/continue.js" defer></script>
</head>
<body data-result="failure">
<main>
<div class="wordmark"><img src="/auth/exec-wordmark.png" alt="Exec"></div>
<div class="copy">
  <h1>Let's try that again</h1>
  <p id="status">That sign-in attempt did not finish. Open Exec to start a fresh attempt.</p>
</div>
<button id="open" type="button">Open Exec</button>
</main>
</body>
</html>"#;
