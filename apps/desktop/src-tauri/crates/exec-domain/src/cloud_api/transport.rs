use std::future::Future;
use std::pin::Pin;

use serde::de::DeserializeOwned;

use super::errors::{cloud_unavailable, server_error};
use super::profile::IMAGE_ERROR_MAX_BYTES;
use super::telemetry::CallTrace;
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
    send_authorized_checked(client, bearer_token, request, || Ok(())).await
}

/// `send_authorized` with a hook that runs after the request is fully built and
/// immediately before it is sent. An `Err` means nothing was sent.
///
/// A request with an image profile uses the no-redirect image client, its own
/// remaining deadline, and the profile's response caps. It is sent exactly once.
pub async fn send_authorized_checked<F>(
    client: &CloudApiClient,
    bearer_token: &str,
    request: Request<'_>,
    before_dispatch: F,
) -> Result<Vec<u8>, ServiceError>
where
    F: FnOnce() -> Result<(), ServiceError>,
{
    let url = client.url(request.segments, request.query)?;
    let profile = request.profile;
    let http = if profile.is_some() {
        &client.image_http
    } else {
        &client.http
    };
    let trace = CallTrace::start();
    let method = request.method.clone();
    let mut outgoing = http
        .request(request.method, url)
        .bearer_auth(bearer_token)
        .header("traceparent", trace.traceparent());
    if let Some(profile) = profile {
        outgoing = outgoing.timeout(profile.deadline());
    }
    for (name, value) in request.headers {
        outgoing = outgoing.header(*name, value);
    }
    if let Some(body) = request.body {
        outgoing = outgoing.json(&body);
    }
    before_dispatch()?;
    let mut response = outgoing.send().await.map_err(|error| {
        trace.unreachable(&method, request.segments, &error);
        cloud_unavailable()
    })?;
    let status = response.status();
    trace.responded(&method, request.segments, status, response.headers());
    let limit = match profile {
        Some(profile) if status.is_success() => profile.success_max_bytes(),
        Some(_) => IMAGE_ERROR_MAX_BYTES,
        None => MAX_RESPONSE_BYTES,
    };
    if profile.is_some()
        && response
            .content_length()
            .is_some_and(|declared| declared > limit as u64)
    {
        return Err(too_large());
    }

    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| cloud_unavailable())? {
        if body.len().saturating_add(chunk.len()) > limit {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
    if status.is_success() {
        return Ok(body);
    }
    Err(server_error(status, &body))
}

fn too_large() -> ServiceError {
    ServiceError::new(
        "cloud_response_too_large",
        "Couldn't load your workspace. Try again.",
        false,
    )
}
