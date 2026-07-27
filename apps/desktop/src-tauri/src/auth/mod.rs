mod api;
mod keychain;

pub use api::PublicUser;
use api::{ApiClient, TokenPair};
use chrono::{DateTime, Utc};
use keychain::{CredentialStore, SystemKeychain};
use serde::Serialize;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthPhase {
    Loading,
    SignedOut,
    SigningIn,
    SignedIn,
    Error,
}
#[derive(Clone, Serialize)]
pub struct AuthView {
    pub phase: AuthPhase,
    pub reason: String,
    pub user: Option<PublicUser>,
    pub message: Option<String>,
}

fn unavailable_keychain_view() -> AuthView {
    AuthView {
        phase: AuthPhase::Error,
        reason: "keychain_unavailable".into(),
        user: None,
        message: Some("Sign-in is not available right now.".into()),
    }
}

enum StoredCredential {
    Present(String),
    Missing,
    Unavailable,
}

fn classify_stored_credential(result: Result<Option<String>, String>) -> StoredCredential {
    match result {
        Ok(Some(credential)) => StoredCredential::Present(credential),
        Ok(None) => StoredCredential::Missing,
        Err(_) => StoredCredential::Unavailable,
    }
}

async fn keychain_task<T: Send + 'static>(task: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    // Keychain access may display a password dialog. It is user-paced and must
    // not time out while the user is entering their password or choosing Allow.
    tokio::task::spawn_blocking(task).await.ok()
}

async fn read_stored_credential(store: Arc<dyn CredentialStore>) -> StoredCredential {
    keychain_task(move || classify_stored_credential(store.get()))
        .await
        .unwrap_or(StoredCredential::Unavailable)
}

async fn store_refresh_credential(store: Arc<dyn CredentialStore>, value: String) -> bool {
    keychain_task(move || store.set(&value).is_ok())
        .await
        .unwrap_or(false)
}

async fn delete_stored_credential(store: Arc<dyn CredentialStore>) -> bool {
    keychain_task(move || store.delete().is_ok())
        .await
        .unwrap_or(false)
}

#[derive(Clone)]
struct Access {
    token: String,
    expires_at: i64,
    absolute_at: i64,
    generation: u64,
    user: PublicUser,
}
pub struct AuthService {
    api: ApiClient,
    store: Arc<dyn CredentialStore>,
    access: RwLock<Option<Access>>,
    view: RwLock<AuthView>,
    refresh_lock: Mutex<()>,
    device_id: String,
    flow_started: RwLock<Option<Instant>>,
    app: AppHandle,
}
impl AuthService {
    pub fn new(app: AppHandle, base: String, device_id: String) -> Arc<Self> {
        Arc::new(Self {
            api: ApiClient::new(base),
            store: Arc::new(SystemKeychain),
            access: RwLock::new(None),
            view: RwLock::new(AuthView {
                phase: AuthPhase::Loading,
                reason: "none".into(),
                user: None,
                message: None,
            }),
            refresh_lock: Mutex::new(()),
            device_id,
            flow_started: RwLock::new(None),
            app,
        })
    }
    pub fn view(&self) -> AuthView {
        self.view.read().unwrap().clone()
    }
    fn publish(&self, v: AuthView) {
        *self.view.write().unwrap() = v.clone();
        let _ = self.app.emit("auth:changed", v);
    }
    pub fn fail_sign_in(&self) {
        *self.flow_started.write().unwrap() = None;
        self.publish(AuthView {
            phase: AuthPhase::Error,
            reason: "sign_in_failed".into(),
            user: None,
            message: Some("Sign-in couldn't be completed. Please try again.".into()),
        });
    }
    pub fn start_url(&self) -> Result<String, String> {
        if self.view.read().unwrap().phase == AuthPhase::SigningIn {
            return Err("sign in already active".into());
        }
        *self.flow_started.write().unwrap() = Some(Instant::now());
        self.publish(AuthView {
            phase: AuthPhase::SigningIn,
            reason: "none".into(),
            user: None,
            message: None,
        });
        Ok(self.api.google_start_url())
    }
    pub fn is_signed_in(&self) -> bool {
        self.access.read().unwrap().is_some()
    }
    pub fn current_user_id(&self) -> Option<String> {
        self.access
            .read()
            .unwrap()
            .as_ref()
            .map(|access| access.user.id.clone())
    }
    pub async fn maintain(self: Arc<Self>) {
        let mut timer = tokio::time::interval(Duration::from_secs(30));
        loop {
            timer.tick().await;
            let flow_timed_out = self
                .flow_started
                .read()
                .unwrap()
                .is_some_and(|started| started.elapsed() >= Duration::from_secs(600));
            if flow_timed_out {
                self.fail_sign_in();
            }
            let has_access = self.access.read().unwrap().is_some();
            if has_access {
                let _ = self.ensure(120).await;
            }
        }
    }
    /// Restore the session as one serialized credential lifecycle: read once,
    /// refresh once, then save the rotated credential once. The returned view
    /// is authoritative for the command that initiated this attempt.
    pub async fn restore(&self) -> AuthView {
        let _guard = self.refresh_lock.lock().await;
        if self.cached(120).is_none() {
            self.restore_locked().await;
        }
        self.view()
    }

    async fn restore_locked(&self) {
        match read_stored_credential(self.store.clone()).await {
            StoredCredential::Present(refresh) => {
                match self.refresh_with_credential(refresh, 120).await {
                    Ok(_) => {}
                    Err(error) if error == "credential_store_unavailable" => {}
                    Err(error) if error == "signed_out" => self.signed_out("none"),
                    Err(_) => self.publish(AuthView {
                        phase: AuthPhase::Error,
                        reason: "network".into(),
                        user: None,
                        message: Some("Sign-in is not available right now.".into()),
                    }),
                }
            }
            StoredCredential::Missing => self.signed_out("none"),
            StoredCredential::Unavailable => self.publish_keychain_unavailable("startup read"),
        }
    }

    pub async fn exchange(&self, code: &str) -> Result<(), String> {
        let _guard = self.refresh_lock.lock().await;
        let result = match self
            .api
            .exchange(code, &self.device_id, "Exec desktop")
            .await
        {
            Ok(pair) => self.commit(pair).await,
            Err(error) => Err(error),
        };
        if let Err(error) = &result {
            if error != "credential_store_unavailable" {
                self.fail_sign_in();
            }
        }
        result
    }
    pub async fn ensure(&self, min_seconds: i64) -> Result<(String, i64, u64), String> {
        if let Some(v) = self.cached(min_seconds) {
            return Ok(v);
        };
        let _guard = self.refresh_lock.lock().await;
        if let Some(v) = self.cached(min_seconds) {
            return Ok(v);
        };
        let refresh = match read_stored_credential(self.store.clone()).await {
            StoredCredential::Present(refresh) => refresh,
            StoredCredential::Missing => return Err("signed_out".into()),
            StoredCredential::Unavailable => {
                self.publish_keychain_unavailable("secure-session read");
                return Err("credential_store_unavailable".into());
            }
        };
        self.refresh_with_credential(refresh, min_seconds).await
    }

    /// Caller holds `refresh_lock`, so no other read, rotation, save, or delete
    /// can overlap this refresh transaction.
    async fn refresh_with_credential(
        &self,
        refresh: String,
        min_seconds: i64,
    ) -> Result<(String, i64, u64), String> {
        match self.api.refresh(&refresh).await {
            Ok(pair) => {
                self.commit(pair).await?;
                self.cached(min_seconds)
                    .ok_or_else(|| "token_too_short".into())
            }
            Err(e) if e == "invalid_refresh_token" || e == "session_absolute_expired" => {
                if !delete_stored_credential(self.store.clone()).await {
                    self.publish_keychain_unavailable("expired sign-in cleanup");
                    return Err("credential_store_unavailable".into());
                }
                self.signed_out(&e);
                Err(e)
            }
            Err(e) => {
                self.publish(AuthView {
                    phase: AuthPhase::Error,
                    reason: "network".into(),
                    user: self.access.read().unwrap().as_ref().map(|a| a.user.clone()),
                    message: Some("Sign-in is not available right now.".into()),
                });
                Err(e)
            }
        }
    }
    fn publish_keychain_unavailable(&self, operation: &str) {
        // macOS returns its detailed keychain status through a native API. Do
        // not expose it to logs or the WebView, but record only the safe
        // operation category so development QA can locate the failure boundary.
        eprintln!("[auth] secure-session credential store unavailable during {operation}");
        self.clear_access();
        self.publish(unavailable_keychain_view());
    }

    fn clear_access(&self) {
        *self.access.write().unwrap() = None;
        if let Some(slot) = self.app.try_state::<Arc<crate::BridgeSlot>>() {
            if let Some(bridge) = slot.get("auth clear") {
                bridge.clear_auth();
            }
        }
    }

    fn cached(&self, min: i64) -> Option<(String, i64, u64)> {
        let now = Utc::now().timestamp();
        self.access
            .read()
            .unwrap()
            .as_ref()
            .filter(|a| a.expires_at - now >= min && a.absolute_at > now)
            .map(|a| (a.token.clone(), a.expires_at, a.generation))
    }
    async fn commit(&self, p: TokenPair) -> Result<(), String> {
        *self.flow_started.write().unwrap() = None;
        let expires = Utc::now().timestamp() + p.expires_in;
        let absolute = DateTime::parse_from_rfc3339(&p.absolute_session_expires_at)
            .map_err(|_| "invalid_server_response")?
            .timestamp();
        if !store_refresh_credential(self.store.clone(), p.refresh_token.clone()).await {
            self.api.logout(&p.access_token).await;
            let _ = delete_stored_credential(self.store.clone()).await;
            self.publish_keychain_unavailable("rotated-session save");
            return Err("credential_store_unavailable".into());
        }
        let generation = self
            .access
            .read()
            .unwrap()
            .as_ref()
            .map_or(1, |a| a.generation + 1);
        let sidecar_token = p.access_token.clone();
        let a = Access {
            token: p.access_token,
            expires_at: expires,
            absolute_at: absolute,
            generation,
            user: p.user.clone(),
        };
        *self.access.write().unwrap() = Some(a);
        if let Some(store) = self.app.try_state::<Arc<crate::store::Store>>() {
            if let Err(error) = store.upsert_user(&p.user) {
                eprintln!("[store] could not cache authenticated user: {error}");
            }
        }
        if let Some(slot) = self.app.try_state::<Arc<crate::BridgeSlot>>() {
            if let Some(bridge) = slot.get("auth update") {
                bridge.update_auth(sidecar_token, expires, generation);
            }
        }
        self.publish(AuthView {
            phase: AuthPhase::SignedIn,
            reason: "none".into(),
            user: Some(p.user),
            message: None,
        });
        Ok(())
    }
    /// Fetch the authoritative profile from GET /v1/me, refresh the cached
    /// user, and republish auth:changed so every window sees the same truth.
    pub async fn fetch_me(&self) -> Result<PublicUser, String> {
        let (token, _, _) = self.ensure(30).await?;
        let user = self.api.me(&token).await?;
        if let Some(a) = self.access.write().unwrap().as_mut() {
            a.user = user.clone();
        }
        if let Some(store) = self.app.try_state::<Arc<crate::store::Store>>() {
            if let Err(error) = store.upsert_user(&user) {
                eprintln!("[store] could not refresh cached user: {error}");
            }
        }
        self.publish(AuthView {
            phase: AuthPhase::SignedIn,
            reason: "none".into(),
            user: Some(user.clone()),
            message: None,
        });
        Ok(user)
    }
    pub async fn logout(&self) -> Result<(), String> {
        let _guard = self.refresh_lock.lock().await;
        let access = { self.access.read().unwrap().clone() };
        if let Some(a) = access {
            self.api.logout(&a.token).await
        };
        if !delete_stored_credential(self.store.clone()).await {
            self.publish_keychain_unavailable("sign-out cleanup");
            return Err("credential_store_unavailable".into());
        }
        self.signed_out("manual");
        Ok(())
    }
    fn signed_out(&self, reason: &str) {
        self.clear_access();
        self.publish(AuthView {
            phase: AuthPhase::SignedOut,
            reason: reason.into(),
            user: None,
            message: None,
        })
    }
}

pub fn load_or_create_device_id(app: &AppHandle) -> String {
    let path = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("device-id"));
    if let Some(path) = path {
        if let Ok(value) = std::fs::read_to_string(&path) {
            if !value.trim().is_empty() {
                return value.trim().to_string();
            }
        }
        let value = uuid::Uuid::new_v4().to_string();
        if let Some(parent) = path.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                eprintln!("[auth] device id directory is unavailable: {error}");
            }
        }
        if let Err(error) = std::fs::write(path, &value) {
            eprintln!("[auth] device id is ephemeral because persistence failed: {error}");
        }
        return value;
    }
    uuid::Uuid::new_v4().to_string()
}

pub fn completion_code(url: &tauri::Url) -> Result<Option<String>, String> {
    if url.scheme() != "exec" || url.host_str() != Some("auth") || url.path() != "/complete" {
        return Err("unexpected auth callback".into());
    }
    let codes: Vec<_> = url.query_pairs().filter(|(key, _)| key == "code").collect();
    let errors: Vec<_> = url
        .query_pairs()
        .filter(|(key, _)| key == "error")
        .collect();
    if codes.len() == 1 && errors.is_empty() && !codes[0].1.is_empty() && codes[0].1.len() <= 128 {
        return Ok(Some(codes[0].1.to_string()));
    }
    if errors.len() == 1 && codes.is_empty() && errors[0].1 == "sign_in_failed" {
        return Ok(None);
    }
    Err("malformed auth callback".into())
}

#[cfg(test)]
mod callback_tests {
    use super::{
        classify_stored_credential, unavailable_keychain_view, AuthPhase, CredentialStore,
        StoredCredential,
    };

    struct DeniedKeychain;

    impl CredentialStore for DeniedKeychain {
        fn get(&self) -> Result<Option<String>, String> {
            Err("denied".into())
        }

        fn set(&self, _: &str) -> Result<(), String> {
            unreachable!("test only exercises reads")
        }

        fn delete(&self) -> Result<(), String> {
            unreachable!("test only exercises reads")
        }
    }
    #[test]
    fn second_credential_read_denial_is_classified_as_unavailable() {
        assert!(matches!(
            classify_stored_credential(DeniedKeychain.get()),
            StoredCredential::Unavailable
        ));
    }

    #[test]
    fn unavailable_credential_store_publishes_safe_recovery_reason() {
        let view = unavailable_keychain_view();
        assert_eq!(view.phase, AuthPhase::Error);
        assert_eq!(view.reason, "keychain_unavailable");
        assert!(view.user.is_none());
        assert_eq!(
            view.message.as_deref(),
            Some("Sign-in is not available right now.")
        );
    }

    #[test]
    fn accepts_only_fixed_bounded_shape() {
        let ok = tauri::Url::parse("exec://auth/complete?code=fake-code").unwrap();
        assert_eq!(
            super::completion_code(&ok).unwrap().as_deref(),
            Some("fake-code")
        );
        for bad in [
            "exec://auth/other?code=x",
            "exec://auth/complete?code=x&code=y",
            "exec://auth/complete?code=x&error=sign_in_failed",
            "https://auth/complete?code=x",
        ] {
            assert!(super::completion_code(&tauri::Url::parse(bad).unwrap()).is_err());
        }
    }
}

#[tauri::command]
pub fn get_auth_state(service: tauri::State<'_, Arc<AuthService>>) -> AuthView {
    service.view()
}

/// Re-attempt a user-authorized read of the OS credential store.
///
/// This command is intentionally only invoked by an explicit recovery action.
/// A failed attempt publishes the same safe unavailable state without polling or
/// exposing platform keychain details to the WebView.
#[tauri::command]
pub async fn retry_keychain_access(
    service: tauri::State<'_, Arc<AuthService>>,
) -> Result<AuthView, String> {
    Ok(service.restore().await)
}

#[tauri::command]
pub fn start_google_auth(service: tauri::State<'_, Arc<AuthService>>) -> Result<(), String> {
    let url = service.start_url()?;
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut c = std::process::Command::new("cmd");
        c.arg("/C").arg("start").arg("");
        c
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "could not open browser".into())
}
#[tauri::command]
pub async fn logout(service: tauri::State<'_, Arc<AuthService>>) -> Result<(), String> {
    service.logout().await
}
#[tauri::command]
pub async fn fetch_me(service: tauri::State<'_, Arc<AuthService>>) -> Result<PublicUser, String> {
    service.fetch_me().await
}
