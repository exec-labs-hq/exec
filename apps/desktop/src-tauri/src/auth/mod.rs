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

#[derive(Clone, Serialize, PartialEq, Eq)]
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
    pub async fn restore(&self) {
        match self.store.get() {
            Ok(Some(_)) => {
                let _ = self.ensure(120).await;
            }
            Ok(None) => self.signed_out("none"),
            Err(_) => self.publish(AuthView {
                phase: AuthPhase::Error,
                reason: "keychain_unavailable".into(),
                user: None,
                message: Some("Sign-in is not available right now.".into()),
            }),
        }
    }
    pub async fn exchange(&self, code: &str) -> Result<(), String> {
        let result = match self
            .api
            .exchange(code, &self.device_id, "Vox desktop")
            .await
        {
            Ok(pair) => self.commit(pair).await,
            Err(error) => Err(error),
        };
        if result.is_err() {
            self.fail_sign_in();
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
        let refresh = self.store.get()?.ok_or_else(|| "signed_out".to_string())?;
        match self.api.refresh(&refresh).await {
            Ok(pair) => {
                self.commit(pair).await?;
                self.cached(min_seconds)
                    .ok_or_else(|| "token_too_short".into())
            }
            Err(e) if e == "invalid_refresh_token" || e == "session_absolute_expired" => {
                if self.store.delete().is_err() {
                    self.publish(AuthView {
                        phase: AuthPhase::Error,
                        reason: "keychain_unavailable".into(),
                        user: None,
                        message: Some("Vox could not clear the expired sign-in. Open Keychain Access and try again.".into()),
                    });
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
        if let Err(error) = self.store.set(&p.refresh_token) {
            self.api.logout(&p.access_token).await;
            if let Err(cleanup_error) = self.store.delete() {
                eprintln!("[auth] failed to remove unusable refresh credential: {cleanup_error}");
            }
            return Err(error);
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
        let access = { self.access.read().unwrap().clone() };
        if let Some(a) = access {
            self.api.logout(&a.token).await
        };
        self.store.delete()?;
        self.signed_out("manual");
        Ok(())
    }
    fn signed_out(&self, reason: &str) {
        *self.access.write().unwrap() = None;
        if let Some(slot) = self.app.try_state::<Arc<crate::BridgeSlot>>() {
            if let Some(bridge) = slot.get("auth clear") {
                bridge.clear_auth();
            }
        }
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
    if url.scheme() != "vox" || url.host_str() != Some("auth") || url.path() != "/complete" {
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
    use super::completion_code;
    #[test]
    fn accepts_only_fixed_bounded_shape() {
        let ok = tauri::Url::parse("vox://auth/complete?code=fake-code").unwrap();
        assert_eq!(completion_code(&ok).unwrap().as_deref(), Some("fake-code"));
        for bad in [
            "vox://auth/other?code=x",
            "vox://auth/complete?code=x&code=y",
            "vox://auth/complete?code=x&error=sign_in_failed",
            "https://auth/complete?code=x",
        ] {
            assert!(completion_code(&tauri::Url::parse(bad).unwrap()).is_err());
        }
    }
}

#[tauri::command]
pub fn get_auth_state(service: tauri::State<'_, Arc<AuthService>>) -> AuthView {
    service.view()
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
