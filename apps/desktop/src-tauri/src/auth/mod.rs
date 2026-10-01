pub mod browser;

use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD},
    Engine as _,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeSession {
    pub token: String,
    pub expires_at: i64,
    pub generation: u64,
    /// The organization the refreshed Clerk session currently claims.
    ///
    /// Native code uses this only for local routing and for stamping usage
    /// ownership. The Go API remains the cryptographic verifier: nothing here
    /// grants access on its own.
    pub active_organization_id: Option<String>,
    pub active_organization_role: Option<String>,
}

const CLERK_CLIENT_TOKEN_KEY: &str = "__clerk_client_jwt";
const CLERK_CLIENT_TOKEN_ACCOUNT: &str = "clerk-client-jwt";
const CLERK_CLIENT_TOKEN_MAX_BYTES: usize = 64 * 1024;
const CLERK_FAPI_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const CLERK_FAPI_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const CLERK_FAPI_REQUEST_MAX_BYTES: usize = 1024 * 1024;
const CLERK_FAPI_MAX_HEADERS: usize = 64;
const CLERK_FAPI_MAX_HEADER_BYTES: usize = 64 * 1024;
const CLERK_FAPI_RESPONSE_MAX_BYTES: usize = 2 * 1024 * 1024;
/// Leaves 20 seconds for the existing cloud request and five seconds for IPC
/// delivery before the renderer's 45-second finite-command watchdog fires.
const CLERK_SESSION_REFRESH_WAIT: Duration = Duration::from_secs(20);

/// The active organization reported by the webview's refreshed Clerk session.
///
/// This is presentation and routing context, not an authorization grant. The
/// Go API independently verifies the signed `org_id` claim on every request.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct ActiveOrganization {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
}

impl ActiveOrganization {
    /// Extract the Workspace context from the exact bearer native will later
    /// send to the API. Keeping a separately supplied organization id created
    /// two competing session truths in the desktop.
    fn from_session_token(token: &str) -> Result<Self, String> {
        #[derive(Deserialize)]
        struct ClerkOrgV2 {
            #[serde(default)]
            id: Option<String>,
            #[serde(default)]
            rol: Option<String>,
        }

        #[derive(Deserialize)]
        struct Claims {
            #[serde(default)]
            org_id: Option<String>,
            #[serde(default)]
            org_role: Option<String>,
            #[serde(default)]
            o: Option<ClerkOrgV2>,
        }

        let payload = token
            .split('.')
            .nth(1)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "invalid_session".to_string())?;
        let decoded = URL_SAFE_NO_PAD
            .decode(payload)
            .or_else(|_| URL_SAFE.decode(payload))
            .map_err(|_| "invalid_session".to_string())?;
        let claims: Claims =
            serde_json::from_slice(&decoded).map_err(|_| "invalid_session".to_string())?;
        let id = claims
            .o
            .as_ref()
            .and_then(|o| o.id.clone())
            .or(claims.org_id);
        let role = claims
            .o
            .as_ref()
            .and_then(|o| o.rol.clone())
            .or(claims.org_role);
        Self { id, role }.normalized()
    }

    /// Reject shapes the rest of the desktop should never observe, so a
    /// malformed value becomes "no organization" rather than a bad identifier
    /// that later reaches a URL or a database row.
    fn normalized(self) -> Result<Self, String> {
        let id = match self.id.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(id) => {
                let valid = id.len() <= 64
                    && id.len() > 4
                    && id.starts_with("org_")
                    && id[4..].chars().all(|c| c.is_ascii_alphanumeric());
                if !valid {
                    return Err("invalid_organization".to_string());
                }
                Some(id.to_string())
            }
        };
        let role = match self.role.as_deref().map(str::trim) {
            Some("org:admin") | Some("admin") => Some("org:admin".to_string()),
            Some("org:member") | Some("member") => Some("org:member".to_string()),
            // An unknown provider role is carried as no role, never as admin.
            _ => None,
        };
        // A role without an organization is meaningless context.
        Ok(Self {
            role: id.as_ref().and(role),
            id,
        })
    }
}

pub use exec_domain::store::PublicUser;

#[derive(Clone)]
struct ClerkSession {
    token: String,
    expires_at: i64,
    generation: u64,
    user: PublicUser,
    active_organization_id: Option<String>,
    active_organization_role: Option<String>,
}

/// In-memory bridge from Clerk's web session to native services.
///
/// Clerk owns credential refresh inside the webview. Native code receives the
/// current short-lived session token and public user mirror. The opaque native
/// client JWT is cached in the OS keychain with an in-memory fallback so Clerk's
/// two first-party webviews share one client. Short-lived session JWTs and
/// provider credentials are never persisted.
pub struct AuthService {
    session: RwLock<Option<ClerkSession>>,
    session_changed: watch::Sender<()>,
    pending_oauth_callback: RwLock<Option<String>>,
    client_token: RwLock<Option<String>>,
    clerk_fapi_host: RwLock<Option<String>>,
}

impl AuthService {
    pub fn new() -> Arc<Self> {
        let (session_changed, _) = watch::channel(());
        Arc::new(Self {
            session: RwLock::new(None),
            session_changed,
            pending_oauth_callback: RwLock::new(None),
            client_token: RwLock::new(None),
            clerk_fapi_host: RwLock::new(None),
        })
    }

    pub fn current_user_id(&self) -> Option<String> {
        self.session
            .read()
            .expect("auth session lock poisoned")
            .as_ref()
            .map(|session| session.user.id.clone())
    }

    pub async fn ensure(&self, min_seconds: i64) -> Result<NativeSession, String> {
        let session = self
            .session
            .read()
            .map_err(|_| "auth_unavailable".to_string())?;
        let session = session.as_ref().ok_or_else(|| "signed_out".to_string())?;
        if session.expires_at <= Utc::now().timestamp() + min_seconds {
            return Err("session_expiring".to_string());
        }
        Ok(NativeSession {
            token: session.token.clone(),
            expires_at: session.expires_at,
            generation: session.generation,
            active_organization_id: session.active_organization_id.clone(),
            active_organization_role: session.active_organization_role.clone(),
        })
    }

    /// The organization active in the current signed session, if any.
    ///
    /// Used to stamp local usage with the organization that owned the work at
    /// the moment it happened. Callers must treat `None` as "no organization
    /// context yet", never as a default organization.
    pub fn active_organization_id(&self) -> Option<String> {
        self.session
            .read()
            .ok()?
            .as_ref()
            .and_then(|session| session.active_organization_id.clone())
    }

    /// Read the verified principal from one session snapshot.
    ///
    /// Consumers that need the user and organization together must use this
    /// method rather than independent accessors: a token refresh may replace
    /// the session between separate lock acquisitions.
    pub(crate) fn verified_principal_parts(
        &self,
    ) -> Option<(String, Option<String>, Option<String>)> {
        let session = self.session.read().ok()?;
        let session = session.as_ref()?;
        Some((
            session.user.id.clone(),
            session.active_organization_id.clone(),
            session.active_organization_role.clone(),
        ))
    }

    /// Public account data that execd stores alongside the verified id during
    /// a session publication. It never contains a bearer credential.
    pub(crate) fn public_user(&self) -> Option<PublicUser> {
        self.session
            .read()
            .ok()?
            .as_ref()
            .map(|session| session.user.clone())
    }

    fn synchronize(
        &self,
        token: String,
        expires_at: i64,
        user: PublicUser,
        organization: ActiveOrganization,
    ) -> Result<(u64, bool), String> {
        Self::validate(&token, expires_at, &user)?;
        let organization = organization.normalized()?;

        let mut current = self
            .session
            .write()
            .map_err(|_| "auth_unavailable".to_string())?;
        let became_signed_in = current.is_none();
        let generation = current
            .as_ref()
            .map_or(1, |session| session.generation.saturating_add(1));
        *current = Some(ClerkSession {
            token,
            expires_at,
            generation,
            user,
            active_organization_id: organization.id,
            active_organization_role: organization.role,
        });
        drop(current);
        self.session_changed.send_replace(());
        Ok((generation, became_signed_in))
    }

    fn validate(token: &str, expires_at: i64, user: &PublicUser) -> Result<(), String> {
        if token.trim().is_empty() || user.id.trim().is_empty() {
            return Err("invalid_session".to_string());
        }
        if expires_at <= Utc::now().timestamp() {
            return Err("expired_session".to_string());
        }
        Ok(())
    }

    fn clear(&self) -> Result<bool, String> {
        let mut current = self
            .session
            .write()
            .map_err(|_| "auth_unavailable".to_string())?;
        let was_signed_in = current.is_some();
        *current = None;
        drop(current);
        if was_signed_in {
            self.session_changed.send_replace(());
        }
        Ok(was_signed_in)
    }

    fn record_oauth_callback(&self, callback: String) -> Result<(), String> {
        *self
            .pending_oauth_callback
            .write()
            .map_err(|_| "auth_unavailable".to_string())? = Some(callback);
        Ok(())
    }

    fn take_oauth_callback(&self) -> Result<Option<String>, String> {
        Ok(self
            .pending_oauth_callback
            .write()
            .map_err(|_| "auth_unavailable".to_string())?
            .take())
    }

    fn client_token(&self) -> Result<Option<String>, String> {
        self.client_token
            .read()
            .map(|token| token.clone())
            .map_err(|_| "auth_unavailable".to_string())
    }

    fn remember_client_token(&self, token: String) -> Result<(), String> {
        *self
            .client_token
            .write()
            .map_err(|_| "auth_unavailable".to_string())? = Some(token);
        Ok(())
    }

    fn forget_client_token(&self) -> Result<(), String> {
        *self
            .client_token
            .write()
            .map_err(|_| "auth_unavailable".to_string())? = None;
        Ok(())
    }

    fn bind_clerk_fapi_host(&self, host: &str) -> Result<bool, String> {
        let mut configured = self
            .clerk_fapi_host
            .write()
            .map_err(|_| "auth_unavailable".to_string())?;
        match configured.as_deref() {
            Some(existing) => Ok(existing == host),
            None => {
                *configured = Some(host.to_string());
                Ok(true)
            }
        }
    }
}

async fn ensure_or_request_refresh_with<F>(
    service: &AuthService,
    min_seconds: i64,
    refresh_wait: Duration,
    request_refresh: F,
) -> Result<Option<NativeSession>, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    // Subscribe before the first check so a refresh racing with admission is
    // either observed by `ensure` or retained as an unread watch change.
    let mut session_changes = service.session_changed.subscribe();
    match service.ensure(min_seconds).await {
        Ok(session) => Ok(Some(session)),
        Err(error) if error == "session_expiring" => {
            request_refresh(crate::ipc::EV_AUTH_REFRESH_REQUIRED)?;
            match tokio::time::timeout(refresh_wait, async {
                loop {
                    session_changes
                        .changed()
                        .await
                        .map_err(|_| "auth_unavailable".to_string())?;
                    match service.ensure(min_seconds).await {
                        Ok(session) => return Ok(Some(session)),
                        Err(error) if error == "session_expiring" => continue,
                        Err(error) => return Err(error),
                    }
                }
            })
            .await
            {
                Ok(result) => result,
                Err(_) => Ok(None),
            }
        }
        Err(error) => Err(error),
    }
}

/// Return a sufficiently fresh native session, or ask Clerk's webview bridge
/// to refresh an expiring token before the caller retries.
pub async fn ensure_or_request_refresh(
    app: &AppHandle,
    service: &AuthService,
    min_seconds: i64,
) -> Result<Option<NativeSession>, String> {
    ensure_or_request_refresh_with(service, min_seconds, CLERK_SESSION_REFRESH_WAIT, |event| {
        app.emit(event, serde_json::json!({}))
            .map_err(|error| format!("auth_refresh_request_failed: {error}"))
    })
    .await
}

#[tauri::command]
pub fn clerk_oauth_callback_url() -> Result<&'static str, String> {
    if crate::qa::enabled() {
        return Err("Sign-in requires a dedicated QA account and backend.".into());
    }
    Ok(browser::callback_url())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClerkFapiRequest {
    method: String,
    url: String,
    publishable_key: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
}

#[derive(Serialize)]
pub struct ClerkFapiResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

fn clerk_frontend_api_host(publishable_key: &str) -> Option<String> {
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
fn is_clerk_frontend_api_url(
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

fn validate_clerk_fapi_request_size(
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

fn clerk_fapi_client() -> Result<&'static reqwest::Client, crate::reliability::ServiceError> {
    static CLIENT: OnceLock<Result<reqwest::Client, ()>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(CLERK_FAPI_CONNECT_TIMEOUT)
                .timeout(CLERK_FAPI_REQUEST_TIMEOUT)
                .pool_idle_timeout(Duration::from_secs(90))
                .pool_max_idle_per_host(8)
                .build()
                .map_err(|_| ())
        })
        .as_ref()
        .map_err(|_| clerk_fapi_error("clerk_fapi_unavailable", true))
}

fn append_fapi_response_chunk(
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
pub async fn clerk_fapi_request(
    service: tauri::State<'_, Arc<AuthService>>,
    request: ClerkFapiRequest,
) -> Result<ClerkFapiResponse, crate::reliability::ServiceError> {
    validate_clerk_fapi_request_size(&request)?;
    let url = reqwest::Url::parse(&request.url)
        .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_url", false))?;
    if !is_clerk_frontend_api_url(&service, &url, &request.publishable_key) {
        return Err(clerk_fapi_error("clerk_fapi_forbidden_host", false));
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_method", false))?;

    let mut headers = reqwest::header::HeaderMap::new();
    for (name, value) in &request.headers {
        // `Origin` and `Host` are set by the transport; never forward them.
        if name.eq_ignore_ascii_case("origin") || name.eq_ignore_ascii_case("host") {
            continue;
        }
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_header", false))?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|_| clerk_fapi_error("clerk_fapi_invalid_header", false))?;
        headers.append(header_name, header_value);
    }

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

    Ok(ClerkFapiResponse {
        status,
        headers: response_headers,
        body,
    })
}

#[tauri::command]
pub fn take_clerk_oauth_callback(
    service: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, String> {
    service.take_oauth_callback()
}

fn validate_client_token_input(key: &str, value: Option<&str>) -> Result<(), String> {
    if key != CLERK_CLIENT_TOKEN_KEY {
        return Err("auth_storage_key_invalid".into());
    }
    if let Some(value) = value {
        if value.is_empty() || value.len() > CLERK_CLIENT_TOKEN_MAX_BYTES {
            return Err("auth_storage_value_invalid".into());
        }
    }
    Ok(())
}

fn clerk_client_token_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("com.exec.app", CLERK_CLIENT_TOKEN_ACCOUNT)
        .map_err(|_| "auth_storage_unavailable".into())
}

fn load_client_token_with<F>(service: &AuthService, read: F) -> Result<Option<String>, String>
where
    F: FnOnce() -> Result<Option<String>, ()>,
{
    if let Some(token) = service.client_token()? {
        return Ok(Some(token));
    }
    match read() {
        Ok(Some(token)) => {
            service.remember_client_token(token.clone())?;
            Ok(Some(token))
        }
        Ok(None) => Ok(None),
        Err(()) => {
            eprintln!("[auth] Clerk client-token persistence is unavailable; using memory only");
            Ok(None)
        }
    }
}

fn save_client_token_with<F>(service: &AuthService, value: String, persist: F) -> Result<(), String>
where
    F: FnOnce(&str) -> Result<(), ()>,
{
    service.remember_client_token(value.clone())?;
    if persist(&value).is_err() {
        eprintln!("[auth] Clerk client-token persistence is unavailable; using memory only");
    }
    Ok(())
}

#[tauri::command]
pub fn get_clerk_client_token(
    service: tauri::State<'_, Arc<AuthService>>,
    key: String,
) -> Result<Option<String>, String> {
    validate_client_token_input(&key, None)?;
    if crate::qa::enabled() {
        return service.client_token();
    }
    load_client_token_with(&service, || {
        let entry = clerk_client_token_entry().map_err(|_| ())?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(()),
        }
    })
}

#[tauri::command]
pub fn save_clerk_client_token(
    service: tauri::State<'_, Arc<AuthService>>,
    key: String,
    value: String,
) -> Result<(), String> {
    validate_client_token_input(&key, Some(&value))?;
    if crate::qa::enabled() {
        return service.remember_client_token(value);
    }
    save_client_token_with(&service, value, |value| {
        clerk_client_token_entry()
            .map_err(|_| ())?
            .set_password(value)
            .map_err(|_| ())
    })
}

#[tauri::command]
pub fn clear_clerk_client_token(
    service: tauri::State<'_, Arc<AuthService>>,
    key: String,
) -> Result<(), String> {
    validate_client_token_input(&key, None)?;
    service.forget_client_token()?;
    if crate::qa::enabled() {
        return Ok(());
    }
    let Ok(entry) = clerk_client_token_entry() else {
        eprintln!("[auth] Clerk client-token persistence is unavailable; cleared memory only");
        return Ok(());
    };
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(_) => {
            eprintln!("[auth] Clerk client-token persistence is unavailable; cleared memory only");
        }
    }
    Ok(())
}

/// One synchronization of the webview's current Clerk session to native state.
///
/// Grouped into a struct so the opaque bearer and public user snapshot arrive
/// atomically. The active Workspace is extracted from the bearer itself.
#[derive(Debug, Deserialize)]
pub struct ClerkSessionSync {
    pub token: String,
    pub expires_at: i64,
    pub user: PublicUser,
}

#[tauri::command(rename_all = "snake_case")]
pub fn sync_clerk_session(
    app: AppHandle,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    session: ClerkSessionSync,
) -> Result<(), String> {
    let ClerkSessionSync {
        token,
        expires_at,
        user,
    } = session;
    // Trust boundary: this command is exposed only to bundled first-party Exec
    // webviews. The Go API remains the authority that cryptographically verifies
    // the Clerk JWT before accepting any protected request.
    AuthService::validate(&token, expires_at, &user)?;
    let user_id = user.id.clone();
    let organization = ActiveOrganization::from_session_token(&token)?;
    // Read before synchronizing: after the swap nothing can say who the
    // previous account was.
    let previous_user_id = service.current_user_id();
    let previous_organization_id = service.active_organization_id();
    let (generation, became_signed_in) =
        service.synchronize(token.clone(), expires_at, user, organization)?;
    // Publish to execd before emitting a session or workspace event. The daemon
    // atomically persists the public user profile and swaps request authority,
    // so a webview can never race ahead with the account it just replaced.
    if let Some(supervisor) = app.try_state::<Arc<crate::daemon_supervisor::DaemonSupervisor>>() {
        let _ = supervisor.publish_session();
    }
    if let Some(bridge) = bridge_slot.get("sync_clerk_session") {
        bridge.update_auth(token, expires_at, generation);
    }
    if became_signed_in {
        // Each window runs its own Clerk instance over one shared native client.
        // Broadcasting the transition lets every window reload and reflect this
        // session, so the Console renders Home instead of the signed-out
        // placeholder. Reloading the initiating window is idempotent.
        let _ = app.emit(crate::ipc::EV_AUTH_SESSION_CHANGED, ());
        if crate::qa::windows_ready() {
            if let Some(console) = app.get_webview_window("console") {
                let _ = console.show();
                if !crate::qa::isolated() {
                    let _ = console.set_focus();
                }
            }
        }
        if let Some(auth) = app.get_webview_window("auth") {
            let _ = auth.hide();
        }
    } else if previous_user_id.as_deref() == Some(user_id.as_str())
        && previous_organization_id != service.active_organization_id()
    {
        // The bearer changed its Workspace claim. Every Console must re-run its
        // gate before it can issue a workspace-scoped command.
        let _ = app.emit(crate::ipc::EV_AUTH_WORKSPACE_CHANGED, ());
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn clear_clerk_session(
    app: AppHandle,
    service: tauri::State<'_, Arc<AuthService>>,
    bridge_slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
) -> Result<(), String> {
    // Read before clearing: once the service forgets the account, nothing can
    // say whose reviewers these were.
    let outgoing = service.current_user_id();
    let was_signed_in = service.clear()?;
    if was_signed_in {
        // A review outlives the surface that started it, which is the point -
        // but it must not outlive the account that asked for it. Stopping is a
        // request to the coordinator, which still owns closing the sessions and
        // settling every run exactly once.
        if outgoing.is_some() {
            if let Some(supervisor) =
                app.try_state::<Arc<crate::daemon_supervisor::DaemonSupervisor>>()
            {
                let _ = supervisor.publish_session();
            }
        }
        if let Some(bridge) = bridge_slot.get("clear_clerk_session") {
            bridge.clear_auth();
        }
        // Broadcast so the auth window's stale Clerk instance reloads and shows
        // the sign-in screen instead of its prior signed-in state.
        let _ = app.emit(crate::ipc::EV_AUTH_SESSION_CHANGED, ());
        if let Some(console) = app.get_webview_window("console") {
            let _ = console.hide();
        }
        if crate::qa::windows_ready() {
            if let Some(auth) = app.get_webview_window("auth") {
                let _ = auth.show();
                if !crate::qa::isolated() {
                    let _ = auth.set_focus();
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{
        append_fapi_response_chunk, clerk_fapi_client, ensure_or_request_refresh_with,
        is_clerk_frontend_api_url, load_client_token_with, save_client_token_with,
        validate_clerk_fapi_request_size, validate_client_token_input, ActiveOrganization,
        AuthService, ClerkFapiRequest, PublicUser, CLERK_CLIENT_TOKEN_KEY,
        CLERK_CLIENT_TOKEN_MAX_BYTES, CLERK_FAPI_MAX_HEADERS, CLERK_FAPI_MAX_HEADER_BYTES,
        CLERK_FAPI_REQUEST_MAX_BYTES, CLERK_FAPI_RESPONSE_MAX_BYTES,
    };

    const DEV_PUBLISHABLE_KEY: &str = concat!(
        "pk_",
        "test_",
        "cHJvdWQtcmF5LTYwLmNsZXJrLmFjY291bnRzLmRldiQ="
    );
    const LIVE_PUBLISHABLE_KEY: &str = concat!("pk_", "live_", "Y2xlcmsuZXhlYy5jb20k");

    #[test]
    fn clerk_fapi_host_is_derived_exactly_from_development_and_live_keys() {
        let development = AuthService::new();
        assert!(is_clerk_frontend_api_url(
            &development,
            &reqwest::Url::parse("https://proud-ray-60.clerk.accounts.dev/v1/client").unwrap(),
            DEV_PUBLISHABLE_KEY,
        ));
        let production = AuthService::new();
        assert!(is_clerk_frontend_api_url(
            &production,
            &reqwest::Url::parse("https://clerk.exec.com/v1/client?rotating_token_nonce=redacted")
                .unwrap(),
            LIVE_PUBLISHABLE_KEY,
        ));
    }

    #[test]
    fn clerk_fapi_host_rejects_unrelated_insecure_and_key_mismatched_urls() {
        let service = AuthService::new();
        assert!(!is_clerk_frontend_api_url(
            &service,
            &reqwest::Url::parse("https://attacker.example/v1/client").unwrap(),
            LIVE_PUBLISHABLE_KEY,
        ));
        assert!(!is_clerk_frontend_api_url(
            &service,
            &reqwest::Url::parse("http://clerk.exec.com/v1/client").unwrap(),
            LIVE_PUBLISHABLE_KEY,
        ));

        let bound = AuthService::new();
        assert!(is_clerk_frontend_api_url(
            &bound,
            &reqwest::Url::parse("https://clerk.exec.com/v1/client").unwrap(),
            LIVE_PUBLISHABLE_KEY,
        ));
        assert!(!is_clerk_frontend_api_url(
            &bound,
            &reqwest::Url::parse("https://proud-ray-60.clerk.accounts.dev/v1/client").unwrap(),
            DEV_PUBLISHABLE_KEY,
        ));
    }

    #[test]
    fn clerk_fapi_response_body_is_bounded() {
        let mut body = Vec::new();
        append_fapi_response_chunk(&mut body, &[0; 8]).expect("small chunk");
        let oversized = vec![0; CLERK_FAPI_RESPONSE_MAX_BYTES];
        assert!(append_fapi_response_chunk(&mut body, &oversized).is_err());
        assert_eq!(body.len(), 8, "rejected chunks must not be appended");
    }

    #[test]
    fn clerk_fapi_request_body_and_headers_are_bounded() {
        let request = |headers, body| ClerkFapiRequest {
            method: "POST".into(),
            url: "https://clerk.exec.com/v1/client".into(),
            publishable_key: LIVE_PUBLISHABLE_KEY.into(),
            headers,
            body,
        };

        validate_clerk_fapi_request_size(&request(
            vec![("authorization".into(), "Bearer redacted".into())],
            Some("x".repeat(CLERK_FAPI_REQUEST_MAX_BYTES)),
        ))
        .expect("boundary-sized request");

        let oversized_body = request(
            Vec::new(),
            Some("x".repeat(CLERK_FAPI_REQUEST_MAX_BYTES + 1)),
        );
        assert_eq!(
            validate_clerk_fapi_request_size(&oversized_body)
                .expect_err("oversized body")
                .code,
            "clerk_fapi_request_too_large"
        );

        let too_many_headers = request(
            (0..=CLERK_FAPI_MAX_HEADERS)
                .map(|index| (format!("x-test-{index}"), "value".into()))
                .collect(),
            None,
        );
        assert_eq!(
            validate_clerk_fapi_request_size(&too_many_headers)
                .expect_err("too many headers")
                .code,
            "clerk_fapi_headers_too_large"
        );

        let oversized_headers = request(
            vec![("x-test".into(), "x".repeat(CLERK_FAPI_MAX_HEADER_BYTES))],
            None,
        );
        assert_eq!(
            validate_clerk_fapi_request_size(&oversized_headers)
                .expect_err("oversized headers")
                .code,
            "clerk_fapi_headers_too_large"
        );
    }

    #[test]
    fn clerk_fapi_client_is_process_shared() {
        let first = clerk_fapi_client().expect("client");
        let second = clerk_fapi_client().expect("client");
        assert!(std::ptr::eq(first, second));
    }

    #[test]
    fn clerk_client_token_cache_accepts_only_its_bounded_fixed_key() {
        assert_eq!(
            validate_client_token_input(CLERK_CLIENT_TOKEN_KEY, Some("client-token")),
            Ok(())
        );
        assert_eq!(
            validate_client_token_input("another-key", Some("client-token")),
            Err("auth_storage_key_invalid".into())
        );
        assert_eq!(
            validate_client_token_input(CLERK_CLIENT_TOKEN_KEY, Some("")),
            Err("auth_storage_value_invalid".into())
        );
        let oversized = "x".repeat(CLERK_CLIENT_TOKEN_MAX_BYTES + 1);
        assert_eq!(
            validate_client_token_input(CLERK_CLIENT_TOKEN_KEY, Some(&oversized)),
            Err("auth_storage_value_invalid".into())
        );
    }

    #[test]
    fn clerk_client_token_remains_shared_in_memory_when_persistence_is_unavailable() {
        let service = AuthService::new();

        assert_eq!(
            load_client_token_with(&service, || Err(())),
            Ok(None),
            "an unavailable Keychain must behave like a cold cache"
        );
        save_client_token_with(&service, "rotated-client-token".into(), |_| Err(()))
            .expect("memory fallback must accept the rotated token");
        assert_eq!(
            load_client_token_with(&service, || panic!("memory must be checked first")),
            Ok(Some("rotated-client-token".into()))
        );
    }

    fn user() -> PublicUser {
        PublicUser {
            id: "user_test123".into(),
            email: "person@example.com".into(),
            email_verified: true,
            display_name: "Test Person".into(),
            given_name: "Test".into(),
            family_name: "Person".into(),
            avatar_url: String::new(),
        }
    }

    #[test]
    fn active_workspace_is_derived_from_the_bearer_claim() {
        // {"org_id":"org_acme","org_role":"org:admin"}, base64url encoded.
        let token = "header.eyJvcmdfaWQiOiJvcmdfYWNtZSIsIm9yZ19yb2xlIjoib3JnOmFkbWluIn0.signature";
        assert_eq!(
            ActiveOrganization::from_session_token(token),
            Ok(ActiveOrganization {
                id: Some("org_acme".into()),
                role: Some("org:admin".into()),
            })
        );
    }

    #[test]
    fn active_workspace_is_derived_from_the_v2_bearer_claim() {
        // {"v":2,"o":{"id":"org_acme","rol":"admin","slg":"acme"}}, base64url encoded.
        let token = "header.eyJ2IjoyLCJvIjp7ImlkIjoib3JnX2FjbWUiLCJyb2wiOiJhZG1pbiIsInNsZyI6ImFjbWUifX0.signature";
        assert_eq!(
            ActiveOrganization::from_session_token(token),
            Ok(ActiveOrganization {
                id: Some("org_acme".into()),
                role: Some("org:admin".into()),
            })
        );
    }

    #[tokio::test]
    async fn synchronized_clerk_session_is_available_to_native_services() {
        let service = AuthService::new();
        let expires_at = chrono::Utc::now().timestamp() + 600;
        assert_eq!(
            service.synchronize(
                "token".into(),
                expires_at,
                user(),
                ActiveOrganization::default()
            ),
            Ok((1, true))
        );
        assert_eq!(service.current_user_id().as_deref(), Some("user_test123"));
        let session = service.ensure(120).await.expect("valid session");
        assert_eq!(
            (
                session.token.as_str(),
                session.expires_at,
                session.generation,
            ),
            ("token", expires_at, 1)
        );
    }

    #[tokio::test]
    async fn expired_or_cleared_sessions_are_not_usable() {
        let service = AuthService::new();
        let expired = chrono::Utc::now().timestamp() - 1;
        assert_eq!(
            service.synchronize(
                "token".into(),
                expired,
                user(),
                ActiveOrganization::default()
            ),
            Err("expired_session".into())
        );
        let valid = chrono::Utc::now().timestamp() + 600;
        service
            .synchronize("token".into(), valid, user(), ActiveOrganization::default())
            .expect("valid session");
        assert!(service.clear().expect("clear session"));
        assert_eq!(service.ensure(0).await, Err("signed_out".into()));
    }

    #[test]
    fn repeated_sync_and_clear_do_not_repeat_window_routing_transitions() {
        let service = AuthService::new();
        let expires_at = chrono::Utc::now().timestamp() + 600;
        assert_eq!(
            service.synchronize(
                "token-1".into(),
                expires_at,
                user(),
                ActiveOrganization::default()
            ),
            Ok((1, true))
        );
        assert_eq!(
            service.synchronize(
                "token-2".into(),
                expires_at,
                user(),
                ActiveOrganization::default()
            ),
            Ok((2, false))
        );
        assert!(service.clear().expect("first clear is a transition"));
        assert!(!service.clear().expect("second clear is a no-op"));
    }

    #[test]
    fn browser_callback_is_consumed_exactly_once() {
        let service = AuthService::new();
        let callback = "exec://auth/callback?state=test".to_string();
        service
            .record_oauth_callback(callback.clone())
            .expect("record callback");

        assert_eq!(service.take_oauth_callback(), Ok(Some(callback)));
        assert_eq!(service.take_oauth_callback(), Ok(None));
    }

    #[tokio::test]
    async fn expiring_session_waits_through_stale_sync_until_fresh_session_arrives() {
        let service = AuthService::new();
        let expires_at = chrono::Utc::now().timestamp() + 5;
        service
            .synchronize(
                "token".into(),
                expires_at,
                user(),
                ActiveOrganization::default(),
            )
            .expect("unexpired session");
        let mut emitted_event = None;
        let refresh_service = service.clone();

        let session =
            ensure_or_request_refresh_with(&service, 10, Duration::from_secs(1), |event| {
                emitted_event = Some(event.to_string());
                tokio::spawn(async move {
                    tokio::task::yield_now().await;
                    refresh_service
                        .synchronize(
                            "still-stale".into(),
                            chrono::Utc::now().timestamp() + 5,
                            user(),
                            ActiveOrganization::default(),
                        )
                        .expect("stale synchronization is still an unexpired session");
                    tokio::task::yield_now().await;
                    refresh_service
                        .synchronize(
                            "fresh".into(),
                            chrono::Utc::now().timestamp() + 600,
                            user(),
                            ActiveOrganization::default(),
                        )
                        .expect("fresh synchronization");
                });
                Ok(())
            })
            .await
            .expect("refresh request");

        let session = session.expect("the admitted caller must receive the fresh session");
        assert_eq!(session.token, "fresh");
        assert_eq!(
            emitted_event.as_deref(),
            Some(crate::ipc::EV_AUTH_REFRESH_REQUIRED)
        );
    }

    #[tokio::test]
    async fn expiring_session_refresh_wait_remains_bounded() {
        let service = AuthService::new();
        service
            .synchronize(
                "token".into(),
                chrono::Utc::now().timestamp() + 5,
                user(),
                ActiveOrganization::default(),
            )
            .expect("unexpired session");

        let session = tokio::time::timeout(
            Duration::from_millis(100),
            ensure_or_request_refresh_with(&service, 10, Duration::from_millis(5), |_| Ok(())),
        )
        .await
        .expect("refresh admission must honor its own deadline")
        .expect("refresh event");

        assert!(session.is_none());
    }
}
