use super::*;
use crate::reliability::ServiceError;

pub(super) const CLERK_CLIENT_TOKEN_KEY: &str = "__clerk_client_jwt";
pub(super) const CLERK_CLIENT_TOKEN_MAX_BYTES: usize = 64 * 1024;

pub(super) fn validate_client_token_input(key: &str, value: Option<&str>) -> Result<(), String> {
    if key != CLERK_CLIENT_TOKEN_KEY {
        return Err("auth_storage_key_invalid".into());
    }
    if value
        .is_some_and(|value| value.trim().is_empty() || value.len() > CLERK_CLIENT_TOKEN_MAX_BYTES)
    {
        return Err("auth_storage_value_invalid".into());
    }
    Ok(())
}

pub(super) fn storage_error(code: &str) -> ServiceError {
    let message = match code {
        "auth_storage_read" => "Exec couldn't read your saved sign-in. Try again without resetting it.",
        "auth_storage_save" => "Exec couldn't save your sign-in on this device. Check available disk space and try again.",
        "auth_storage_delete" => "Exec couldn't remove your saved sign-in. Please try signing out again.",
        "auth_storage_invalid" => "Your saved sign-in couldn't be opened safely. Reset saved sign-in to continue.",
        "auth_logout_pending" => "Finish signing out to continue.",
        "auth_stale" | "stale_session_transition" => "Your sign-in changed while this request was running. Please try again.",
        _ => "Sign-in is temporarily unavailable. Please try again.",
    };
    ServiceError::new(
        code,
        message,
        !matches!(code, "auth_storage_invalid" | "auth_logout_pending"),
    )
}

pub(super) async fn blocking_auth<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, ServiceError> {
    static ADMISSION: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    let permit = ADMISSION
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(16)))
        .clone()
        .try_acquire_owned()
        .map_err(|_| storage_error("auth_busy"))?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        operation()
    })
    .await
    .map_err(|_| storage_error("auth_unavailable"))?;
    result.map_err(|code| storage_error(&code))
}

pub(super) fn host(service: &AuthService, publishable_key: &str) -> Result<String, String> {
    let host = fapi::clerk_frontend_api_host(publishable_key).ok_or("auth_storage_key_invalid")?;
    if !service.bind_clerk_fapi_host(&host)? {
        return Err("auth_storage_key_invalid".into());
    }
    Ok(host)
}

#[tauri::command]
pub fn get_clerk_auth_epoch(service: tauri::State<'_, Arc<AuthService>>) -> u64 {
    service.transition_epoch()
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_clerk_client_token(
    service: tauri::State<'_, Arc<AuthService>>,
    key: String,
    publishable_key: String,
) -> Result<Option<String>, ServiceError> {
    let service = service.inner().clone();
    blocking_auth(move || {
        validate_client_token_input(&key, None)?;
        let host = host(&service, &publishable_key)?;
        let _guard = service
            .transition_lock
            .lock()
            .map_err(|_| "auth_unavailable")?;
        service.require_auth_work(service.transition_epoch(), false)?;
        service.client_tokens.get(&host)
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_clerk_client_token(
    service: tauri::State<'_, Arc<AuthService>>,
    key: String,
    value: String,
    publishable_key: String,
    auth_epoch: u64,
) -> Result<(), ServiceError> {
    let service = service.inner().clone();
    blocking_auth(move || {
        validate_client_token_input(&key, Some(&value))?;
        let host = host(&service, &publishable_key)?;
        service.save_client_credential(&host, value, auth_epoch)
    })
    .await
}

impl AuthService {
    pub(super) fn save_client_credential(
        &self,
        host: &str,
        value: String,
        epoch: u64,
    ) -> Result<(), String> {
        validate_client_token_input(CLERK_CLIENT_TOKEN_KEY, Some(&value))?;
        let _guard = self
            .transition_lock
            .lock()
            .map_err(|_| "auth_unavailable")?;
        self.require_auth_work(epoch, false)?;
        self.client_tokens.save(host, value)
    }

    pub(super) fn clear_client_credential_locked(&self) -> Result<(), String> {
        self.transition_generation.fetch_add(1, Ordering::AcqRel);
        self.oauth_epoch.store(0, Ordering::Release);
        self.pending_oauth_callback
            .write()
            .map_err(|_| "auth_unavailable")?
            .take();
        let host = self
            .clerk_fapi_host
            .read()
            .map_err(|_| "auth_unavailable")?
            .clone();
        self.client_tokens.clear(host.as_deref())
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn clear_clerk_client_token(
    service: tauri::State<'_, Arc<AuthService>>,
    key: String,
    publishable_key: String,
) -> Result<(), ServiceError> {
    let service = service.inner().clone();
    blocking_auth(move || {
        validate_client_token_input(&key, None)?;
        host(&service, &publishable_key)?;
        let _guard = service
            .transition_lock
            .lock()
            .map_err(|_| "auth_unavailable")?;
        service.clear_client_credential_locked()
    })
    .await
}

#[cfg(test)]
pub(super) fn load_client_token_with(
    service: &AuthService,
    read: impl FnOnce() -> Result<Option<String>, ()>,
) -> Result<Option<String>, String> {
    service
        .client_tokens
        .load_with(|| read().map_err(|_| "auth_storage_read".to_string()))
}

#[cfg(test)]
pub(super) fn save_client_token_with(
    service: &AuthService,
    value: String,
    persist: impl FnOnce(&str) -> Result<(), ()>,
) -> Result<(), String> {
    service.client_tokens.save_with(value, |token| {
        persist(token).map_err(|_| "auth_storage_save".to_string())
    })
}
