//! HTTP request handling, token validation, and secret injection for `ScopedSandboxProxy`.

use std::io;

use reqwest::Url;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::proxy::{ProxyConfig, UpstreamCredentialSource};
use super::proxy_body::forward_response;

const MAX_HEADER_BYTES: usize = 32 * 1024;

const MAX_PROXY_BODY_BYTES: usize = 4 * 1024 * 1024;

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b.iter())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

pub(super) async fn handle_proxy_conn(
    mut stream: impl AsyncRead + AsyncWrite + Unpin,
    config: &ProxyConfig,
    expected_token: &str,
    creds: &dyn UpstreamCredentialSource,
    client: &reqwest::Client,
) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(8192);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if buf.len() == MAX_HEADER_BYTES {
            return write_status(&mut stream, 431, "request headers too large").await;
        }
        let read_limit = (MAX_HEADER_BYTES - buf.len()).min(chunk.len());
        let n = stream.read(&mut chunk[..read_limit]).await?;
        if n == 0 {
            return Ok(());
        }
        let scan_from = buf.len().saturating_sub(3);
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf[scan_from..].windows(4).position(|w| w == b"\r\n\r\n") {
            break scan_from + pos + 4;
        }
    };
    if chrono::Utc::now().timestamp_millis() > config.deadline_at_ms {
        return write_status(&mut stream, 401, "sandbox proxy lease expired").await;
    }
    let header_text = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = header_text.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("");
    let (mut presented_tok, mut content_len, mut anthropic_version) = (None, 0usize, None);
    let mut content_type = "application/json".to_owned();
    for line in lines {
        let Some((name, val)) = line.split_once(':') else {
            continue;
        };
        let val = val.trim();
        if name.eq_ignore_ascii_case("authorization") {
            if let Some(rest) = val
                .strip_prefix("Bearer ")
                .or_else(|| val.strip_prefix("bearer "))
            {
                presented_tok = Some(rest.trim().to_owned());
            }
        } else if name.eq_ignore_ascii_case("x-api-key") {
            presented_tok = Some(val.to_owned());
        } else if name.eq_ignore_ascii_case("content-length") {
            content_len = val.parse().unwrap_or(0);
        } else if name.eq_ignore_ascii_case("content-type") {
            content_type = val.to_owned();
        } else if name.eq_ignore_ascii_case("anthropic-version") {
            anthropic_version = Some(val.to_owned());
        }
    }
    if content_len > MAX_PROXY_BODY_BYTES {
        return write_status(&mut stream, 413, "payload too large").await;
    }
    if !presented_tok
        .as_deref()
        .is_some_and(|t| constant_time_eq(t.as_bytes(), expected_token.as_bytes()))
    {
        return write_status(&mut stream, 401, "invalid sandbox token").await;
    }
    // Model calls and model listings are the only traffic the harnesses send.
    let req_method = match method {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        _ => return write_status(&mut stream, 405, "method not permitted").await,
    };
    let mut body = buf.split_off(header_end);
    body.truncate(content_len);
    if body.len() < content_len {
        let already_read = body.len();
        body.try_reserve_exact(content_len - already_read)
            .map_err(io::Error::other)?;
        body.resize(content_len, 0);
        stream.read_exact(&mut body[already_read..]).await?;
    }
    if let Some((code, message)) = config
        .pinned_model
        .as_deref()
        .and_then(|pinned| pin_violation(&body, pinned))
    {
        return write_status(&mut stream, code, message).await;
    }
    let Some((target_url, auth_header)) = resolve_upstream(raw_path, config, creds) else {
        tracing::debug!(target: "sandbox", code = "proxy_route_unavailable", "sandbox proxy request refused");
        return write_status(&mut stream, 403, "route or credential unavailable").await;
    };
    let mut builder = client
        .request(req_method, target_url)
        .header("Content-Type", content_type)
        .header(auth_header.0, auth_header.1)
        .body(body);
    if let Some(ver) = anthropic_version {
        builder = builder.header("anthropic-version", ver);
    }
    match builder.send().await {
        Ok(response) => forward_response(&mut stream, response).await,
        Err(_) => write_status(&mut stream, 502, "upstream unreachable").await,
    }
}

/// Refuses a body that could carry a model other than the pinned one. A body
/// that cannot be read as JSON is refused too, since it cannot be checked.
fn pin_violation(body: &[u8], pinned: &str) -> Option<(u16, &'static str)> {
    if body.is_empty() {
        return None;
    }
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(body) else {
        return Some((400, "request body must be JSON for this sandbox run"));
    };
    match json.get("model") {
        None => None,
        Some(model) if model.as_str() == Some(pinned) => None,
        Some(_) => Some((403, "model not permitted for this sandbox run")),
    }
}

fn resolve_upstream(
    raw_path: &str,
    config: &ProxyConfig,
    creds: &dyn UpstreamCredentialSource,
) -> Option<(Url, (&'static str, String))> {
    if let Some(path) = raw_path.strip_prefix("/anthropic") {
        let url = upstream_url(&config.anthropic_upstream, path)?;
        let key = creds.provider_key("claude_code")?;
        Some((url, ("x-api-key", key)))
    } else if let Some(path) = raw_path.strip_prefix("/openai") {
        let url = upstream_url(&config.openai_upstream, path)?;
        let key = creds
            .provider_key("codex")
            .or_else(|| creds.provider_key("pi"))?;
        Some((url, ("Authorization", format!("Bearer {key}"))))
    } else if raw_path.starts_with("/v1/inference/") {
        let base = config.cloud_api_upstream.as_deref()?;
        let url = upstream_url(base, raw_path)?;
        let inference_root = upstream_url(base, "/v1/inference/")?;
        if !url.path().starts_with(inference_root.path()) {
            return None;
        }
        let lease = creds.runner_lease_bearer()?;
        Some((url, ("Authorization", format!("Bearer {lease}"))))
    } else {
        None
    }
}

fn upstream_url(base: &str, suffix: &str) -> Option<Url> {
    let (path, query) = suffix
        .split_once('?')
        .map_or((suffix, None), |(path, query)| (path, Some(query)));
    let path = if path.is_empty() { "/" } else { path };
    if !path.starts_with('/') || path.contains(['\\', '#']) {
        return None;
    }

    let mut url = Url::parse(base).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let path = format!("{}{path}", url.path().trim_end_matches('/'));
    url.set_path(&path);
    url.set_query(query);
    Some(url)
}

pub(super) async fn write_status(
    stream: &mut (impl AsyncWrite + Unpin),
    code: u16,
    msg: &str,
) -> std::io::Result<()> {
    let payload =
        serde_json::json!({"error":{"code":"sandbox_proxy_rejected","message":msg}}).to_string();
    let resp = format!(
        "HTTP/1.1 {code} ERR\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(resp.as_bytes()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FixtureCredentials;

    impl UpstreamCredentialSource for FixtureCredentials {
        fn provider_key(&self, _harness_id: &str) -> Option<String> {
            Some("fixture".into())
        }

        fn runner_lease_bearer(&self) -> Option<String> {
            None
        }
    }

    #[test]
    fn provider_routes_require_a_complete_namespace() {
        let config = ProxyConfig {
            anthropic_upstream: "https://provider.example.test".into(),
            openai_upstream: "https://provider.example.test".into(),
            ..ProxyConfig::default()
        };
        let valid = resolve_upstream("/anthropic/v1/messages", &config, &FixtureCredentials)
            .expect("provider route");
        assert_eq!(
            valid.0.as_str(),
            "https://provider.example.test/v1/messages"
        );
        assert!(resolve_upstream("/anthropic-status", &config, &FixtureCredentials).is_none());
        assert!(resolve_upstream("/openai-status", &config, &FixtureCredentials).is_none());
    }
}
