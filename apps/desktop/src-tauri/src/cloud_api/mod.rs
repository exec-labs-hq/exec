//! The single bounded, authenticated connection from the desktop to the Exec API.
//!
//! Why this exists: before it, every caller built its own reqwest client, its
//! own deadlines, and its own error strings. That made bounds impossible to
//! reason about and let raw provider text reach the UI. Every desktop-to-cloud
//! request now goes through one client that owns the bearer token, the finite
//! bounds, the response size limit, and the safe error mapping.
//!
//! Deadline ordering is deliberate and must not invert:
//!   Go route 15 s  <  Rust request 20 s  <  React IPC 45 s
//! A renderer watchdog must never pre-empt a request the host is still bounding.

pub mod loops;
pub mod organizations;
pub mod plans;

use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::reliability::{ServiceError, SuggestedActionKind};

/// Bounds. See the module comment for why the ordering matters.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Responses are bounded so a compromised or malfunctioning server cannot
/// exhaust desktop memory through a single reply.
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
/// A token must outlive the whole request, otherwise the API would reject a
/// request the desktop already committed to sending.
const MIN_TOKEN_LIFETIME_SECONDS: i64 = 30;

/// The managed cloud connection. Construction validates configuration once at
/// startup so no request path has to re-parse or re-trust an environment value.
#[derive(Debug)]
pub struct CloudApiClient {
    base_url: reqwest::Url,
    http: reqwest::Client,
}

impl CloudApiClient {
    /// Build the client from `EXEC_API_BASE_URL`.
    ///
    /// A non-loopback base URL must use HTTPS. Bearer tokens must never be sent
    /// over plaintext to a remote host, and this is the one place that can
    /// enforce it for every caller.
    pub fn from_environment() -> Result<Self, String> {
        let raw = std::env::var("EXEC_API_BASE_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:8080".to_string());
        Self::new(raw.trim())
    }

    pub fn new(raw_base_url: &str) -> Result<Self, String> {
        let base_url = reqwest::Url::parse(raw_base_url.trim_end_matches('/'))
            .map_err(|_| "cloud_api_base_url_invalid".to_string())?;
        if !base_url.username().is_empty() || base_url.password().is_some() {
            return Err("cloud_api_base_url_invalid".to_string());
        }
        let loopback = matches!(base_url.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
        match base_url.scheme() {
            "https" => {}
            "http" if loopback => {}
            _ => return Err("cloud_api_base_url_insecure".to_string()),
        }
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(4)
            .build()
            .map_err(|_| "cloud_api_unavailable".to_string())?;
        Ok(Self { base_url, http })
    }

    /// Resolve a path against the validated base URL.
    ///
    /// Path segments are appended, never interpolated into a parsed string, so
    /// a caller-supplied identifier cannot escape into another host or path.
    fn url(
        &self,
        segments: &[&str],
        query: &[(&str, String)],
    ) -> Result<reqwest::Url, ServiceError> {
        let mut url = self.base_url.clone();
        {
            let mut path = url
                .path_segments_mut()
                .map_err(|_| ServiceError::internal())?;
            for segment in segments {
                path.push(segment);
            }
        }
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (name, value) in query {
                if !value.is_empty() {
                    pairs.append_pair(name, value);
                }
            }
        }
        Ok(url)
    }
}

/// One outgoing cloud request.
pub struct Request<'a> {
    pub method: reqwest::Method,
    pub segments: &'a [&'a str],
    pub query: &'a [(&'a str, String)],
    pub headers: &'a [(&'a str, String)],
    pub body: Option<serde_json::Value>,
}

impl<'a> Request<'a> {
    pub fn get(segments: &'a [&'a str]) -> Self {
        Self {
            method: reqwest::Method::GET,
            segments,
            query: &[],
            headers: &[],
            body: None,
        }
    }

    pub fn with_query(mut self, query: &'a [(&'a str, String)]) -> Self {
        self.query = query;
        self
    }

    /// Attach request headers (e.g. `If-Match` for an optimistic-concurrency
    /// precondition). Values are applied verbatim; callers pass only vetted,
    /// non-secret metadata.
    pub fn with_headers(mut self, headers: &'a [(&'a str, String)]) -> Self {
        self.headers = headers;
        self
    }

    pub fn post(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::POST,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
        })
    }

    /// A complete-state write addressed by a client-reserved id.
    ///
    /// Used where the sender is publishing something it already decided, so a
    /// repeat is not a second event. That is what makes a retry after a lost
    /// response safe without an idempotency ledger on either side.
    pub fn put(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::PUT,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
        })
    }

    pub fn patch(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::PATCH,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
        })
    }

    pub fn delete(segments: &'a [&'a str]) -> Self {
        Self {
            method: reqwest::Method::DELETE,
            segments,
            query: &[],
            headers: &[],
            body: None,
        }
    }
}

/// Send one authenticated request and decode a bounded JSON response.
///
/// The token is obtained per request rather than cached, so an organization
/// switch that refreshed the Clerk session is reflected immediately.
pub async fn send<T: DeserializeOwned>(
    app: &AppHandle,
    request: Request<'_>,
) -> Result<T, ServiceError> {
    let body = send_raw(app, request).await?;
    if body.is_empty() {
        // A 204 has no body; callers that expect a unit type still succeed.
        return serde_json::from_str("null").map_err(|_| ServiceError::internal());
    }
    serde_json::from_slice(&body).map_err(|_| {
        ServiceError::new(
            "cloud_response_invalid",
            "Couldn't load your workspace. Try again.",
            true,
        )
        .with_action(SuggestedActionKind::Retry, "Try again")
    })
}

async fn send_raw(app: &AppHandle, request: Request<'_>) -> Result<Vec<u8>, ServiceError> {
    let client = app
        .try_state::<Arc<CloudApiClient>>()
        .ok_or_else(cloud_unavailable)?
        .inner()
        .clone();
    let auth = app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(cloud_unavailable)?
        .inner()
        .clone();

    // A token close to expiry is refused here and a refresh is requested, so
    // the API never has to reject a request the desktop could have prevented.
    let session = crate::auth::ensure_or_request_refresh(app, &auth, MIN_TOKEN_LIFETIME_SECONDS)
        .await
        .map_err(|error| match error.as_str() {
            "signed_out" => ServiceError::new("signed_out", "Sign in to continue.", false),
            _ => cloud_unavailable(),
        })?
        .ok_or_else(|| {
            ServiceError::new(
                "session_refreshing",
                "Reconnecting your account. Try again.",
                true,
            )
            .with_action(SuggestedActionKind::Retry, "Try again")
        })?;

    let url = client.url(request.segments, request.query)?;
    let mut outgoing = client
        .http
        .request(request.method, url)
        .bearer_auth(&session.token);
    for (name, value) in request.headers {
        outgoing = outgoing.header(*name, value);
    }
    if let Some(body) = request.body {
        outgoing = outgoing.json(&body);
    }
    let mut response = outgoing.send().await.map_err(|_| cloud_unavailable())?;
    let status = response.status();

    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| cloud_unavailable())? {
        if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(ServiceError::new(
                "cloud_response_too_large",
                "Couldn't load your workspace. Try again.",
                false,
            ));
        }
        body.extend_from_slice(&chunk);
    }
    if status.is_success() {
        return Ok(body);
    }
    Err(server_error(status, &body))
}

/// Convert the API's JSON error envelope into the shared desktop contract.
///
/// Only the server's reviewed code and message are carried across. A response
/// that is not a recognized envelope becomes generic copy rather than leaking
/// arbitrary body text into the UI.
fn server_error(status: reqwest::StatusCode, body: &[u8]) -> ServiceError {
    #[derive(serde::Deserialize)]
    struct Envelope {
        error: EnvelopeError,
    }
    #[derive(serde::Deserialize)]
    struct EnvelopeError {
        code: String,
        message: String,
        #[serde(default)]
        request_id: String,
        #[serde(default)]
        retryable: bool,
    }
    if let Ok(envelope) = serde_json::from_slice::<Envelope>(body) {
        if !envelope.error.code.is_empty() && !envelope.error.message.is_empty() {
            let mut error = ServiceError::new(
                envelope.error.code,
                envelope.error.message,
                envelope.error.retryable || status.as_u16() >= 500,
            );
            if !envelope.error.request_id.is_empty() {
                error = error.with_request_id(envelope.error.request_id);
            }
            if error.retryable {
                error = error.with_action(SuggestedActionKind::Retry, "Try again");
            }
            return error;
        }
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return ServiceError::new("signed_out", "Sign in to continue.", false);
    }
    if status.as_u16() >= 500 {
        return cloud_unavailable();
    }
    ServiceError::new(
        "cloud_request_failed",
        "Couldn't complete that workspace action.",
        false,
    )
}

fn cloud_unavailable() -> ServiceError {
    ServiceError::new(
        "cloud_unavailable",
        "Couldn't load your workspace. Try again.",
        true,
    )
    .with_action(SuggestedActionKind::Retry, "Try again")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plaintext_is_only_permitted_for_loopback_development() {
        assert!(CloudApiClient::new("http://127.0.0.1:8080").is_ok());
        assert!(CloudApiClient::new("http://localhost:8080").is_ok());
        assert!(CloudApiClient::new("https://api.exec.test").is_ok());
        assert_eq!(
            CloudApiClient::new("http://api.exec.test").unwrap_err(),
            "cloud_api_base_url_insecure"
        );
        assert_eq!(
            CloudApiClient::new("ftp://api.exec.test").unwrap_err(),
            "cloud_api_base_url_insecure"
        );
    }

    #[test]
    fn credentials_embedded_in_the_base_url_are_rejected() {
        assert_eq!(
            CloudApiClient::new("https://user:secret@api.exec.test").unwrap_err(),
            "cloud_api_base_url_invalid"
        );
        assert_eq!(
            CloudApiClient::new("not a url").unwrap_err(),
            "cloud_api_base_url_invalid"
        );
    }

    #[test]
    fn path_segments_cannot_escape_the_configured_host() {
        let client = CloudApiClient::new("https://api.exec.test").unwrap();
        let url = client
            .url(&["v1", "organizations", "../../evil", "members"], &[])
            .unwrap();
        assert_eq!(url.host_str(), Some("api.exec.test"));
        assert!(url
            .as_str()
            .starts_with("https://api.exec.test/v1/organizations/"));
        assert!(!url.as_str().contains("//evil"));
    }

    #[test]
    fn query_values_are_percent_encoded_and_empty_values_are_omitted() {
        let client = CloudApiClient::new("https://api.exec.test").unwrap();
        let url = client
            .url(
                &["v1", "organizations"],
                &[("cursor", "a b&c=d".to_string()), ("status", String::new())],
            )
            .unwrap();
        assert_eq!(url.query(), Some("cursor=a+b%26c%3Dd"));
    }

    #[test]
    fn deadline_ordering_never_inverts() {
        // The Go route bound is 15 s and the React IPC bound is 45 s. This host
        // bound must sit strictly between them, or a healthy slow request would
        // be reported as a host failure.
        assert!(REQUEST_TIMEOUT > Duration::from_secs(15));
        assert!(REQUEST_TIMEOUT < Duration::from_secs(45));
        assert!(CONNECT_TIMEOUT < REQUEST_TIMEOUT);
    }

    #[test]
    fn server_envelopes_are_carried_through_and_unknown_bodies_are_not() {
        let error = server_error(
            reqwest::StatusCode::CONFLICT,
            br#"{"error":{"code":"last_admin_required","message":"A workspace needs at least one admin.","request_id":"r1","retryable":false}}"#,
        );
        assert_eq!(error.code, "last_admin_required");
        assert_eq!(error.request_id.as_deref(), Some("r1"));
        assert!(!error.retryable);

        let opaque = server_error(
            reqwest::StatusCode::BAD_REQUEST,
            b"<html>stack trace</html>",
        );
        assert_eq!(opaque.code, "cloud_request_failed");
        assert!(!opaque.message.contains("stack"));

        let unavailable = server_error(reqwest::StatusCode::BAD_GATEWAY, b"");
        assert_eq!(unavailable.code, "cloud_unavailable");
        assert!(unavailable.retryable);
    }
}
