use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, Url};

use super::browser_assets::{
    CONTINUATION_HTML, CONTINUATION_SCRIPT, CONTINUATION_STYLES, FAILURE_HTML, ICON_PNG,
    WORDMARK_PNG,
};
use super::AuthService;

const DEVELOPMENT_CALLBACK_URL: &str = "http://127.0.0.1:47821/auth/callback";
const PACKAGED_CALLBACK_URL: &str = "exec://auth/callback";
const CONTINUATION_PATH: &str = "/auth/continue";
const CONTINUATION_STYLES_PATH: &str = "/auth/exec.css";
const CONTINUATION_SCRIPT_PATH: &str = "/auth/continue.js";
const WORDMARK_PATH: &str = "/auth/exec-wordmark.png";
const ICON_PATH: &str = "/auth/exec-icon.png";
enum LoopbackRequest {
    Callback(Url),
    Continue,
    Styles,
    Script,
    Wordmark,
    Icon,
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
            tracing::warn!(target: "auth", "could not initialize the browser callback listener");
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

                let session_payload: Vec<u8>;
                let (status, content_type, body): (&str, &str, &[u8]) = match request {
                    Some(LoopbackRequest::Callback(url)) => {
                        let callback_app = app.clone();
                        let result = tauri::async_runtime::spawn_blocking(move || {
                            receive_callback(&callback_app, &url)
                        })
                        .await
                        .map_err(|_| "auth_unavailable".to_string())
                        .and_then(|result| result);
                        match result {
                            Ok(()) => (
                                "200 OK",
                                "text/html; charset=utf-8",
                                CONTINUATION_HTML.as_bytes(),
                            ),
                            Err(_error) => {
                                // Never log the callback URL. Its query can contain Clerk nonces.
                                tracing::warn!(target: "auth", "browser callback rejected");
                                (
                                    "400 Bad Request",
                                    "text/html; charset=utf-8",
                                    FAILURE_HTML.as_bytes(),
                                )
                            }
                        }
                    }
                    Some(LoopbackRequest::Continue) => {
                        let is_session = raw_text.contains("X-Exec-Action: session")
                            || raw_text.contains("x-exec-action: session");
                        let is_action = raw_text.contains("X-Exec-Action: open")
                            || raw_text.contains("x-exec-action: open")
                            || (!is_session
                                && !raw_text.contains("text/html")
                                && raw_text.contains("sec-fetch-dest: empty"));
                        if is_session {
                            session_payload = serde_json::json!({
                                "email": current_user_email(&app),
                            })
                            .to_string()
                            .into_bytes();
                            (
                                "200 OK",
                                "application/json; charset=utf-8",
                                session_payload.as_slice(),
                            )
                        } else if is_action {
                            let foreground_app = app.clone();
                            let _ = tauri::async_runtime::spawn_blocking(move || {
                                foreground_active_window(&foreground_app);
                            })
                            .await;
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
                    Some(LoopbackRequest::Icon) => ("200 OK", "image/png", ICON_PNG),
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
        ICON_PATH => return Some(LoopbackRequest::Icon),
        _ => {}
    }
    if !target.starts_with('/') {
        return None;
    }
    let url = Url::parse(&format!("http://127.0.0.1:47821{target}")).ok()?;
    (url.path() == "/auth/callback").then_some(LoopbackRequest::Callback(url))
}

fn foreground_auth_window(app: &AppHandle) {
    super::window::foreground(app);
}

fn current_user_email(app: &AppHandle) -> Option<String> {
    app.try_state::<Arc<AuthService>>()?
        .public_user()
        .map(|user| user.email)
        .filter(|email| !email.trim().is_empty())
}

/// Bring the app's current primary window forward when the user returns from the
/// system browser via "Open Exec". After a completed sign-in the Console is the
/// live window and the auth window is hidden, so foregrounding auth would strand
/// the user behind a second, empty window. Follow the session instead.
pub(super) fn foreground_active_window(app: &AppHandle) {
    if crate::qa::isolated() {
        return;
    }
    let signed_in = app
        .try_state::<Arc<AuthService>>()
        .is_some_and(|service| service.current_user_id().is_some());
    if !signed_in {
        super::window::foreground(app);
        return;
    }
    if let Some(window) = app.get_window("console") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub(super) fn validate_callback(url: &Url) -> Result<(), String> {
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
#[path = "browser_tests.rs"]
mod tests;
