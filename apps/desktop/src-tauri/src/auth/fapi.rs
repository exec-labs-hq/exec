use super::*;
use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
    Engine as _,
};

pub(super) const CLERK_FAPI_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const CLERK_FAPI_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const CLERK_FAPI_REQUEST_MAX_BYTES: usize = 1024 * 1024;
pub(super) const CLERK_FAPI_MAX_HEADERS: usize = 64;
pub(super) const CLERK_FAPI_MAX_HEADER_BYTES: usize = 64 * 1024;
pub(super) const CLERK_FAPI_RESPONSE_MAX_BYTES: usize = 2 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClerkFapiRequest {
    pub(super) method: String,
    pub(super) url: String,
    pub(super) publishable_key: String,
    pub(super) headers: Vec<(String, String)>,
    pub(super) body: Option<String>,
    pub(super) auth_epoch: u64,
    #[serde(default)]
    pub(super) logout: bool,
}

#[derive(Serialize)]
pub struct ClerkFapiResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

pub(super) fn clerk_frontend_api_host(publishable_key: &str) -> Option<String> {
    let encoded = publishable_key
        .trim()
        .strip_prefix("pk_test_")
        .or_else(|| publishable_key.trim().strip_prefix("pk_live_"))?;
    let decoded = STANDARD
        .decode(encoded)
        .or_else(|_| STANDARD_NO_PAD.decode(encoded))
        .ok()?;
    let decoded = std::str::from_utf8(&decoded).ok()?;
    let host = decoded.strip_suffix('$')?;
    let probe = reqwest::Url::parse(&format!("https://{host}/")).ok()?;
    (probe.host_str() == Some(host)
        && probe.port().is_none()
        && probe.username().is_empty()
        && probe.password().is_none())
    .then(|| host.to_string())
}

/// Permit only the exact Frontend API host encoded by Clerk's configured
/// publishable key. The first valid request binds the process to that host so a
/// later webview cannot retarget the native proxy with a different public key.
pub(super) fn is_clerk_frontend_api_url(
    service: &AuthService,
    url: &reqwest::Url,
    publishable_key: &str,
) -> bool {
    let Some(expected_host) = clerk_frontend_api_host(publishable_key) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str() == Some(expected_host.as_str())
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && service
            .bind_clerk_fapi_host(&expected_host)
            .unwrap_or(false)
}

fn clerk_fapi_error(code: &str, retryable: bool) -> crate::reliability::ServiceError {
    crate::reliability::ServiceError::new(
        code,
        "Sign-in is temporarily unavailable. Please try again.",
        retryable,
    )
}

pub(super) fn validate_clerk_fapi_request_size(
    request: &ClerkFapiRequest,
) -> Result<(), crate::reliability::ServiceError> {
    if request
        .body
        .as_ref()
        .is_some_and(|body| body.len() > CLERK_FAPI_REQUEST_MAX_BYTES)
    {
        return Err(clerk_fapi_error("clerk_fapi_request_too_large", false));
    }
    if request.headers.len() > CLERK_FAPI_MAX_HEADERS {
        return Err(clerk_fapi_error("clerk_fapi_headers_too_large", false));
    }
    let header_bytes = request.headers.iter().fold(0usize, |total, (name, value)| {
        total.saturating_add(name.len()).saturating_add(value.len())
    });
    if header_bytes > CLERK_FAPI_MAX_HEADER_BYTES {
        return Err(clerk_fapi_error("clerk_fapi_headers_too_large", false));
    }
    Ok(())
}

pub(super) fn clerk_fapi_client(
) -> Result<&'static reqwest::Client, crate::reliability::ServiceError> {
    static CLIENT: OnceLock<Result<reqwest::Client, ()>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(CLERK_FAPI_CONNECT_TIMEOUT)
                .timeout(CLERK_FAPI_REQUEST_TIMEOUT)
                .redirect(reqwest::redirect::Policy::none())
                .pool_idle_timeout(Duration::from_secs(90))
                .pool_max_idle_per_host(8)
                .build()
                .map_err(|_| ())
        })
        .as_ref()
        .map_err(|_| clerk_fapi_error("clerk_fapi_unavailable", true))
}

pub(super) fn append_fapi_response_chunk(
    body: &mut Vec<u8>,
    chunk: &[u8],
) -> Result<(), crate::reliability::ServiceError> {
    if body.len().saturating_add(chunk.len()) > CLERK_FAPI_RESPONSE_MAX_BYTES {
        return Err(clerk_fapi_error("clerk_fapi_response_too_large", false));
    }
    body.extend_from_slice(chunk);
    Ok(())
}

/// Response headers that describe a wire encoding reqwest has already resolved.
/// Forwarding them onto a locally constructed `Response` would misdescribe the
/// decoded body, so they are dropped.
fn is_hop_by_hop_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "content-encoding" | "content-length" | "transfer-encoding" | "connection"
    )
}

/// Proxy a single Clerk Frontend API request through reqwest so it carries the
/// native `Authorization` bearer without a browser `Origin` header. Clerk's FAPI
/// rejects requests that present both. The host is locked to Clerk's Frontend
/// API to keep this from becoming a general-purpose fetch for the webview.
#[tauri::command]
pub async fn clerk_fapi_request<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    service: tauri::State<'_, Arc<AuthService>>,
    request: ClerkFapiRequest,
) -> Result<ClerkFapiResponse, crate::reliability::ServiceError> {
    validate_clerk_fapi_request_size(&request)?;
    service
        .require_auth_work(request.auth_epoch, request.logout)
        .map_err(|code| client_commands::storage_error(&code))?;
    let url = reqwest::Url::parse(&request.url)
        .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_url", false))?;
    if !is_clerk_frontend_api_url(&service, &url, &request.publishable_key) {
        return Err(clerk_fapi_error("clerk_fapi_forbidden_host", false));
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_method", false))?;

    if request.logout && !super::logout_request::allowed(&method, &url) {
        return Err(clerk_fapi_error("clerk_fapi_forbidden_logout", false));
    }
    let mut headers = reqwest::header::HeaderMap::new();
    for (name, value) in &request.headers {
        // `Origin` and `Host` are set by the transport; never forward them.
        if name.eq_ignore_ascii_case("origin")
            || name.eq_ignore_ascii_case("host")
            || name.eq_ignore_ascii_case("x-exec-auth-epoch")
            || name.eq_ignore_ascii_case("x-exec-auth-logout")
        {
            continue;
        }
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_header", false))?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_header", false))?;
        headers.append(header_name, header_value);
    }

    let deleting_account = if !request.logout && account_deletion::is_self_delete(&method, &url) {
        service.commit_in_epoch(request.auth_epoch, || Ok(service.verified_user_id()))?
    } else {
        None
    };
    let client = clerk_fapi_client()?;
    let mut outgoing = client.request(method, url).headers(headers);
    if let Some(body) = request.body {
        outgoing = outgoing.body(body);
    }

    let mut response = outgoing
        .send()
        .await
        .map_err(|_| clerk_fapi_error("clerk_fapi_unavailable", true))?;
    let status = response.status().as_u16();
    let client_token = response
        .headers()
        .get(reqwest::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.strip_prefix("Bearer ").unwrap_or(value).to_string());
    let response_headers = response
        .headers()
        .iter()
        .filter(|(name, _)| !is_hop_by_hop_header(name.as_str()))
        .map(|(name, value)| {
            (
                name.as_str().to_string(),
                value.to_str().unwrap_or_default().to_string(),
            )
        })
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| clerk_fapi_error("clerk_fapi_unavailable", true))?
    {
        append_fapi_response_chunk(&mut body, &chunk)?;
    }
    let body = String::from_utf8(body)
        .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_response", false))?;

    if let Some(owner) = deleting_account {
        if account_deletion::confirms_account(status, &body, &owner) {
            crate::voice_input::history::purge_confirmed_account(&app, owner).await;
        }
    }

    // Commit only after receiving the complete bounded response. Failed reads
    // and old requests preserve the prior restore credential.
    let service = service.inner().clone();
    let host = url_host(&request.publishable_key)?;
    client_commands::blocking_auth(move || {
        if request.logout {
            Ok(())
        } else if let Some(token) = client_token {
            service.save_client_credential(&host, token, request.auth_epoch)
        } else {
            service.require_auth_work(request.auth_epoch, false)
        }
    })
    .await?;
    Ok(ClerkFapiResponse {
        status,
        headers: response_headers,
        body,
    })
}

fn url_host(key: &str) -> Result<String, crate::reliability::ServiceError> {
    clerk_frontend_api_host(key).ok_or_else(|| clerk_fapi_error("clerk_fapi_forbidden_host", false))
}

#[cfg(test)]
#[path = "dto_goldens_test.rs"]
mod dto_goldens_test;
