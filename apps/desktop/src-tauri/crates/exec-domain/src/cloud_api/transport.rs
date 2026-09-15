use std::future::Future;
use std::pin::Pin;

use serde::de::DeserializeOwned;

use super::errors::{cloud_unavailable, server_error};
use super::{CloudApiClient, Request};
use crate::reliability::{ServiceError, SuggestedActionKind};

const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

/// A host-owned authenticated connection to the organization API.
///
/// The host obtains credentials immediately before each call. The domain never
/// receives an auth service, stores a bearer token, or decides when a session
/// may be refreshed.
pub trait CloudGateway: Send + Sync {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>>;
}

/// Send one authenticated request through the host capability and decode a
/// bounded JSON response.
pub async fn send<T: DeserializeOwned>(
    gateway: &dyn CloudGateway,
    request: Request<'_>,
) -> Result<T, ServiceError> {
    let body = gateway.send_bytes(request).await?;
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

/// Execute a request using an already-admitted bearer token.
///
/// This is deliberately low-level: only a host capability implementation may
/// call it after it has applied its principal and refresh policy.
pub async fn send_authorized(
    client: &CloudApiClient,
    bearer_token: &str,
    request: Request<'_>,
) -> Result<Vec<u8>, ServiceError> {
    let url = client.url(request.segments, request.query)?;
    let mut outgoing = client
        .http
        .request(request.method, url)
        .bearer_auth(bearer_token);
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
