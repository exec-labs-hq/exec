use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, Url};

use super::AuthService;

const DEVELOPMENT_CALLBACK_URL: &str = "http://127.0.0.1:47821/auth/callback";
const PACKAGED_CALLBACK_URL: &str = "exec://auth/callback";
const CONTINUATION_PATH: &str = "/auth/continue";
const CONTINUATION_STYLES_PATH: &str = "/auth/exec.css";
const CONTINUATION_SCRIPT_PATH: &str = "/auth/continue.js";
const WORDMARK_PATH: &str = "/auth/exec-wordmark.png";
const WORDMARK_PNG: &[u8] =
    include_bytes!("../../icons/text-only-white/exec-text-only-white-128x128.png");

// This standalone browser document cannot consume the WebView's compiled Tailwind bundle.
// Keep this deliberately small token subset identical to ui/styles/index.css.
const CONTINUATION_STYLES: &str = r#":root {
  color-scheme: dark;
  --background: #0a0a0b;
  --foreground: #ededed;
  --card: #151517;
  --muted: rgb(255 255 255 / 5%);
  --muted-foreground: rgb(237 237 237 / 46%);
  --border: rgb(255 255 255 / 7%);
  --border-strong: rgb(255 255 255 / 12%);
  --ring: #7b87f5;
  --radius-card: 12px;
  --radius-control: 6px;
  --duration-fast: 120ms;
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable", sans-serif;
  --font-display: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI Variable", sans-serif;
}
* { box-sizing: border-box; }
body {
  min-height: 100vh;
  margin: 0;
  display: grid;
  place-items: center;
  background: var(--background);
  color: var(--foreground);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
main {
  width: min(42rem, calc(100% - 3rem));
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
}
.wordmark {
  position: relative;
  width: 5rem;
  height: 1.75rem;
  margin-bottom: 1.25rem;
  overflow: hidden;
}
.wordmark img {
  position: absolute;
  left: 0;
  top: 50%;
  width: 5rem;
  height: 5rem;
  object-fit: contain;
  transform: translateY(-50%);
}
.copy { margin-bottom: 1rem; }
h1 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.375rem;
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: -0.02em;
}
p {
  max-width: 28rem;
  margin: 0.5rem 0 0;
  color: var(--muted-foreground);
  font-size: 0.875rem;
  line-height: 1.45;
}
button {
  height: 2rem;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  padding: 0 0.875rem;
  background: var(--foreground);
  color: var(--background);
  font: 500 0.8125rem/1 var(--font-sans);
  cursor: pointer;
  transition: opacity var(--duration-fast) ease;
}
button:hover { opacity: 0.9; }
button:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 3px;
}
button:disabled { cursor: wait; opacity: 0.6; }
"#;

const CONTINUATION_SCRIPT: &str = r#"const button = document.getElementById('open');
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

const CONTINUATION_HTML: &str = r#"<!doctype html>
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

const FAILURE_HTML: &str = r#"<!doctype html>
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

enum LoopbackRequest {
    Callback(Url),
    Continue,
    Styles,
    Script,
    Wordmark,
}

pub fn callback_url() -> &'static str {
    if cfg!(debug_assertions) {
        DEVELOPMENT_CALLBACK_URL
    } else {
        PACKAGED_CALLBACK_URL
    }
}

static LAST_PROCESSED_CALLBACK: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

pub fn receive_callback(app: &AppHandle, url: &Url) -> Result<(), String> {
    validate_callback(url)?;
    let service = app
        .try_state::<Arc<AuthService>>()
        .ok_or_else(|| "auth_unavailable".to_string())?;

    let is_duplicate = {
        let mut last = LAST_PROCESSED_CALLBACK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if last.as_deref() == Some(url.as_str()) {
            true
        } else {
            *last = Some(url.as_str().to_string());
            false
        }
    };

    if !is_duplicate {
        service.record_oauth_callback(url.as_str().to_string())?;
        foreground_auth_window(app);
        app.emit_to("auth", crate::ipc::EV_AUTH_OAUTH_CALLBACK, url.as_str())
            .map_err(|error| format!("auth_callback_delivery_failed: {error}"))?;
    }
    Ok(())
}

pub fn start_development_listener(app: AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if !cfg!(debug_assertions) {
        return Ok(());
    }

    let listener = std::net::TcpListener::bind("127.0.0.1:47821")?;
    listener.set_nonblocking(true)?;
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
            eprintln!("[auth] could not initialize the browser callback listener");
            return;
        };
        loop {
            let Ok((mut stream, _peer)) = listener.accept().await else {
                continue;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};

                let mut request = [0_u8; 8192];
                let read = stream.read(&mut request).await.unwrap_or(0);
                let raw_text = std::str::from_utf8(&request[..read]).unwrap_or("");
                let first_line = raw_text.lines().next();
                let target = first_line.and_then(request_target);
                let request = target.and_then(loopback_request);

                let (status, content_type, body): (&str, &str, &[u8]) = match request {
                    Some(LoopbackRequest::Callback(url)) => match receive_callback(&app, &url) {
                        Ok(()) => (
                            "200 OK",
                            "text/html; charset=utf-8",
                            CONTINUATION_HTML.as_bytes(),
                        ),
                        Err(error) => {
                            // Never log the callback URL. Its query can contain Clerk nonces.
                            eprintln!("[auth] browser callback rejected: {error}");
                            (
                                "400 Bad Request",
                                "text/html; charset=utf-8",
                                FAILURE_HTML.as_bytes(),
                            )
                        }
                    },
                    Some(LoopbackRequest::Continue) => {
                        let is_action = raw_text.contains("X-Exec-Action: open")
                            || raw_text.contains("x-exec-action: open")
                            || (!raw_text.contains("text/html")
                                && raw_text.contains("sec-fetch-dest: empty"));
                        if is_action {
                            foreground_active_window(&app);
                            ("204 No Content", "text/plain; charset=utf-8", b"")
                        } else {
                            (
                                "200 OK",
                                "text/html; charset=utf-8",
                                CONTINUATION_HTML.as_bytes(),
                            )
                        }
                    }
                    Some(LoopbackRequest::Styles) => (
                        "200 OK",
                        "text/css; charset=utf-8",
                        CONTINUATION_STYLES.as_bytes(),
                    ),
                    Some(LoopbackRequest::Script) => (
                        "200 OK",
                        "text/javascript; charset=utf-8",
                        CONTINUATION_SCRIPT.as_bytes(),
                    ),
                    Some(LoopbackRequest::Wordmark) => ("200 OK", "image/png", WORDMARK_PNG),
                    _ => (
                        "400 Bad Request",
                        "text/html; charset=utf-8",
                        FAILURE_HTML.as_bytes(),
                    ),
                };
                let headers = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(headers.as_bytes()).await;
                let _ = stream.write_all(body).await;
                let _ = stream.shutdown().await;
            });
        }
    });
    Ok(())
}

fn request_target(line: &str) -> Option<&str> {
    let mut parts = line.split_whitespace();
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some("GET"), Some(target), Some(version), None)
            if target.starts_with('/') && version.starts_with("HTTP/1.") =>
        {
            Some(target)
        }
        _ => None,
    }
}

fn loopback_request(target: &str) -> Option<LoopbackRequest> {
    match target {
        CONTINUATION_PATH => return Some(LoopbackRequest::Continue),
        CONTINUATION_STYLES_PATH => return Some(LoopbackRequest::Styles),
        CONTINUATION_SCRIPT_PATH => return Some(LoopbackRequest::Script),
        WORDMARK_PATH => return Some(LoopbackRequest::Wordmark),
        _ => {}
    }
    if !target.starts_with('/') {
        return None;
    }
    let url = Url::parse(&format!("http://127.0.0.1:47821{target}")).ok()?;
    (url.path() == "/auth/callback").then_some(LoopbackRequest::Callback(url))
}

fn foreground_auth_window(app: &AppHandle) {
    if crate::qa::isolated() {
        return;
    }
    if let Some(auth) = app.get_webview_window("auth") {
        let _ = auth.show();
        let _ = auth.set_focus();
    }
}

/// Bring the app's current primary window forward when the user returns from the
/// system browser via "Open Exec". After a completed sign-in the Console is the
/// live window and the auth window is hidden, so foregrounding auth would strand
/// the user behind a second, empty window. Follow the session instead.
fn foreground_active_window(app: &AppHandle) {
    if crate::qa::isolated() {
        return;
    }
    let signed_in = app
        .try_state::<Arc<AuthService>>()
        .is_some_and(|service| service.current_user_id().is_some());
    let target = if signed_in { "console" } else { "auth" };
    if let Some(window) = app.get_webview_window(target) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn validate_callback(url: &Url) -> Result<(), String> {
    let is_development = url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(47821)
        && url.path() == "/auth/callback";
    let is_packaged = url.scheme() == "exec"
        && url.host_str() == Some("auth")
        && url.port().is_none()
        && url.path() == "/callback";
    if !is_development && !is_packaged {
        return Err("invalid_callback_route".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("callback_credentials_forbidden".to_string());
    }
    if url.fragment().is_some() {
        return Err("callback_fragment_forbidden".to_string());
    }
    if url.query().is_none_or(str::is_empty) {
        return Err("callback_query_missing".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{loopback_request, request_target, validate_callback, LoopbackRequest};
    use tauri::Url;

    #[test]
    fn accepts_only_exact_clerk_browser_callback_routes() {
        for valid in [
            "http://127.0.0.1:47821/auth/callback?__clerk_status=verified",
            "exec://auth/callback?__clerk_status=verified",
        ] {
            assert!(validate_callback(&Url::parse(valid).unwrap()).is_ok());
        }
        for invalid in [
            "https://127.0.0.1:47821/auth/callback?state=x",
            "http://localhost:47821/auth/callback?state=x",
            "http://127.0.0.1:47822/auth/callback?state=x",
            "http://127.0.0.1:47821/wrong?state=x",
            "exec://attacker/callback?state=x",
            "exec://auth/callback",
            "exec://auth/callback?state=x#fragment",
        ] {
            assert!(
                validate_callback(&Url::parse(invalid).unwrap()).is_err(),
                "accepted {invalid}"
            );
        }
    }

    #[test]
    fn loopback_listener_accepts_only_bounded_get_targets() {
        assert_eq!(
            request_target("GET /auth/callback?state=x HTTP/1.1"),
            Some("/auth/callback?state=x")
        );
        assert!(request_target("POST /auth/callback?state=x HTTP/1.1").is_none());
        assert!(request_target("GET https://attacker.example/?state=x HTTP/1.1").is_none());
        assert!(matches!(
            loopback_request("/auth/callback?state=x"),
            Some(LoopbackRequest::Callback(_))
        ));
        assert!(matches!(
            loopback_request("/auth/callback"),
            Some(LoopbackRequest::Callback(_))
        ));
        assert!(matches!(
            loopback_request("/auth/continue"),
            Some(LoopbackRequest::Continue)
        ));
        assert!(matches!(
            loopback_request("/auth/exec.css"),
            Some(LoopbackRequest::Styles)
        ));
        assert!(matches!(
            loopback_request("/auth/continue.js"),
            Some(LoopbackRequest::Script)
        ));
        assert!(matches!(
            loopback_request("/auth/exec-wordmark.png"),
            Some(LoopbackRequest::Wordmark)
        ));
        assert!(loopback_request("/auth/continue?state=x").is_none());
        assert!(loopback_request("/auth/exec.css?state=x").is_none());
        assert!(loopback_request("/wrong?state=x").is_none());
        assert_eq!(
            validate_callback(&Url::parse("http://127.0.0.1:47821/auth/callback").unwrap()),
            Err("callback_query_missing".to_string())
        );
    }

    #[test]
    fn browser_continuation_uses_exec_design_and_never_replays_the_oauth_callback() {
        assert!(super::CONTINUATION_HTML.contains("Open Exec"));
        assert!(super::CONTINUATION_HTML.contains("/auth/exec-wordmark.png"));
        assert!(super::CONTINUATION_HTML.contains("/auth/exec.css"));
        assert!(super::CONTINUATION_HTML.contains("/auth/continue.js"));
        assert!(super::CONTINUATION_SCRIPT.contains("fetch('/auth/continue'"));
        assert!(super::CONTINUATION_SCRIPT.contains("Start a new sign-in attempt there."));
        assert!(super::CONTINUATION_SCRIPT.contains("replaceState"));
        assert!(super::CONTINUATION_SCRIPT.contains("exec_auth_continuation"));
        assert!(!super::CONTINUATION_HTML.contains("/auth/callback"));
        assert!(super::CONTINUATION_STYLES.contains("--background: #0a0a0b"));
        assert!(super::CONTINUATION_STYLES.contains("--radius-control: 6px;"));
        assert!(super::CONTINUATION_STYLES.contains("height: 2rem;"));
        assert!(super::CONTINUATION_STYLES.contains("align-items: flex-start"));
        assert_eq!(&super::WORDMARK_PNG[..8], b"\x89PNG\r\n\x1a\n");
    }
}
