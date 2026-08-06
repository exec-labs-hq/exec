//! Desktop-owned lifecycle and command boundary for the Harness Host.
//!
//! The TypeScript host owns vendor SDKs and protocols, but it never receives
//! Tauri authority. This module starts it lazily, retains process ownership in
//! Rust, and exposes only typed, bounded operations to the renderer.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::operation::process::ChildProcessRegistry;
use crate::reliability::ServiceError;
use crate::store::ledger::{
    AppendItem, ContentOrigin, ConversationBinding, ConversationState, ItemKind, ItemSource,
    LedgerError, LedgerItem, NewConversationBinding, NewTurn, TurnTerminalState,
};
use crate::store::Store;

use super::bridge::{
    resolve_core_root, EventObserver, HarnessHostBridge, HarnessHostLaunchConfig, RequestError,
};
use super::protocol::{
    AcknowledgedResult, ConfigurationProbeRequest, ConfigurationProbeResult,
    HarnessConfigurationTargetKind, HarnessEventEnvelope, HarnessId, HarnessRequest,
    HarnessResponse, InventoryRefreshRequest, InventoryResult, SessionCloseRequest,
    SessionCreateRequest, SessionInterruptRequest, SessionInvokeCommandRequest, SessionReadyResult,
    SessionRespondRequest, SessionResumeRequest, SessionSendRequest, StringUnknownRecord,
};

/// Renderer event carrying a validated, sequence-checked visible harness event.
pub const HARNESS_EVENT: &str = "harness:event";
/// A sequence gap requires an authoritative snapshot reload for this chat.
pub const HARNESS_RESYNCHRONISE: &str = "harness:resynchronise";

/// The durable projection a thread needs on first paint or after a reconnect.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessConversationSnapshot {
    pub binding: ConversationBinding,
    pub items: Vec<LedgerItem>,
}

/// Durable Harness Host conversations for one worktree, newest first.
///
/// This is the only restore projection exposed to the renderer.  It prevents
/// the retired generic conversation tables from becoming a second source of
/// truth beside the append-only ledger.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessThreadConversations {
    pub conversations: Vec<ConversationBinding>,
}

/// The one persisted conversation a worktree restores on entry.
///
/// The timeline intentionally travels with the binding so the renderer can
/// render durable history before it asks the native harness to reconnect.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessThreadRestore {
    pub conversation: Option<HarnessConversationSnapshot>,
}

enum RuntimeState {
    Vacant,
    Starting,
    Running {
        user_id: String,
        bridge: Arc<HarnessHostBridge>,
    },
}

/// One lazily-started host process for this desktop lifetime.
///
/// Starting a host entails a bounded native process handshake, so it happens on
/// a blocking worker rather than Tauri's event loop. The condition variable
/// makes concurrent Settings and composer requests share that one start rather
/// than race to launch two processes.
pub struct HarnessHostRuntime {
    state: Mutex<RuntimeState>,
    started: Condvar,
    store: Arc<Store>,
}

impl HarnessHostRuntime {
    pub fn new(store: Arc<Store>) -> Self {
        Self {
            state: Mutex::new(RuntimeState::Vacant),
            started: Condvar::new(),
            store,
        }
    }

    fn bridge(&self, app: &AppHandle, user_id: &str) -> Result<Arc<HarnessHostBridge>, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Harness Host is unavailable.".to_string())?;
        loop {
            match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id => return Ok(bridge.clone()),
                RuntimeState::Running { .. } => {
                    // A desktop host is scoped to its authenticated user because
                    // executable overrides are user-local. Tear it down before
                    // starting the next user's process so no configuration can
                    // cross an account boundary.
                    let stale = match std::mem::replace(&mut *state, RuntimeState::Vacant) {
                        RuntimeState::Running { bridge, .. } => bridge,
                        _ => unreachable!("matched Running state"),
                    };
                    drop(state);
                    stale.shutdown();
                    return self.bridge(app, user_id);
                }
                RuntimeState::Starting => {
                    state = self
                        .started
                        .wait(state)
                        .map_err(|_| "Harness Host is unavailable.".to_string())?;
                }
                RuntimeState::Vacant => {
                    *state = RuntimeState::Starting;
                    break;
                }
            }
        }
        drop(state);

        let result = (|| {
            let core_root = resolve_core_root()?;
            let executable_paths = self.store.harness_executable_paths(user_id)?;
            let mut sensitive_environment = std::collections::HashMap::new();
            if let Ok(Some(api_key)) = harness_api_key(user_id, "claude_code") {
                sensitive_environment.insert("EXEC_HARNESS_CLAUDE_API_KEY".into(), api_key);
            }
            let observer: Arc<dyn EventObserver> = Arc::new(DesktopEventObserver {
                app: app.clone(),
                store: self.store.clone(),
            });
            HarnessHostBridge::spawn(
                &core_root,
                ChildProcessRegistry::global(),
                observer,
                HarnessHostLaunchConfig {
                    executable_paths,
                    sensitive_environment,
                },
            )
            .map(Arc::new)
        })();

        let mut state = self
            .state
            .lock()
            .map_err(|_| "Harness Host is unavailable.".to_string())?;
        *state = match &result {
            Ok(bridge) => RuntimeState::Running {
                user_id: user_id.to_string(),
                bridge: bridge.clone(),
            },
            Err(_) => RuntimeState::Vacant,
        };
        self.started.notify_all();
        result
    }

    pub async fn request(
        self: Arc<Self>,
        app: AppHandle,
        user_id: String,
        request: HarnessRequest,
    ) -> Result<HarnessResponse, ServiceError> {
        let bridge = tauri::async_runtime::spawn_blocking(move || self.bridge(&app, &user_id))
            .await
            .map_err(|_| {
                ServiceError::new(
                    "harness_unavailable",
                    "Coding agents are unavailable right now.",
                    true,
                )
            })?
            .map_err(|_| {
                ServiceError::new(
                    "harness_unavailable",
                    "Coding agents are unavailable right now.",
                    true,
                )
            })?;
        bridge.request(request).await.map_err(service_error)
    }

    /// Close must never boot a host merely to tell it about a session from a
    /// previous process lifetime. A missing running bridge means the remote
    /// process is already gone, so only local terminal cleanup remains.
    async fn request_if_running(
        &self,
        user_id: &str,
        request: HarnessRequest,
    ) -> Option<Result<HarnessResponse, ServiceError>> {
        let bridge = match self.state.lock() {
            Ok(state) => match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id => Some(bridge.clone()),
                RuntimeState::Vacant | RuntimeState::Starting | RuntimeState::Running { .. } => {
                    None
                }
            },
            Err(_) => None,
        }?;
        Some(bridge.request(request).await.map_err(service_error))
    }

    pub fn shutdown(&self) {
        let bridge = match self.state.lock() {
            Ok(mut state) => match std::mem::replace(&mut *state, RuntimeState::Vacant) {
                RuntimeState::Running { bridge, .. } => Some(bridge),
                RuntimeState::Vacant | RuntimeState::Starting => None,
            },
            Err(_) => None,
        };
        self.started.notify_all();
        if let Some(bridge) = bridge {
            bridge.shutdown();
        }
    }

    /// Restart after a persisted launch setting changes. A running vendor
    /// session cannot safely be switched to a different executable in place.
    pub fn restart(&self) {
        self.shutdown();
    }

    /// A closed conversation must not retain its sequence counter for the rest
    /// of the desktop lifetime. The host may reuse a native id after close.
    pub fn forget_session(&self, conversation_id: &str) {
        if let Ok(state) = self.state.lock() {
            if let RuntimeState::Running { bridge, .. } = &*state {
                bridge.forget_session(conversation_id);
            }
        }
    }
}

struct DesktopEventObserver {
    app: AppHandle,
    store: Arc<Store>,
}

impl EventObserver for DesktopEventObserver {
    fn observe(&self, envelope: HarnessEventEnvelope) {
        if let Some(conversation_id) = envelope.session_id.as_deref() {
            if let Err(error) = self.store.append_harness_event(
                conversation_id,
                &envelope,
                chrono::Utc::now().timestamp(),
            ) {
                // Rendering an event that did not become durable would make a
                // restored thread disagree with what the user just saw. Drop it
                // instead and retain only safe diagnostics for support.
                eprintln!("[harness-host] could not persist a native event: {error}");
                return;
            }
        }
        if let Err(error) = self.app.emit(HARNESS_EVENT, envelope) {
            eprintln!("[harness-host] could not publish a harness event: {error}");
        }
    }

    fn reject(&self, reason: String) {
        eprintln!("[harness-host] ignored an invalid native event: {reason}");
    }

    fn resynchronise(&self, session_id: &str) {
        if let Err(error) = self.app.emit(HARNESS_RESYNCHRONISE, session_id) {
            eprintln!("[harness-host] could not request conversation reload: {error}");
        }
    }

    fn disconnected(&self) {
        eprintln!("[harness-host] process disconnected");
    }
}

/// Refresh the available native harnesses. This is the only operation Settings
/// needs before a person has chosen a worktree conversation.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_inventory(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    refresh_inventory(runtime.inner().clone(), app, user_id, harness_id).await
}

async fn refresh_inventory(
    runtime: Arc<HarnessHostRuntime>,
    app: AppHandle,
    user_id: String,
    harness_id: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    let response = runtime
        .request(
            app,
            user_id,
            HarnessRequest::InventoryRefreshRequest(InventoryRefreshRequest {
                harness_id: harness_id.map(HarnessId),
                op: "inventory.refresh".into(),
            }),
        )
        .await?;
    match response {
        HarnessResponse::InventoryResult(result) => Ok(result),
        _ => Err(ServiceError::new(
            "harness_unavailable",
            "Coding agents did not return their availability.",
            true,
        )),
    }
}

/// Persist one audited executable override and restart the managed host.
///
/// The renderer can submit a string but cannot declare what it controls: Rust
/// first probes the selected pack and accepts a path only for its declared
/// `executable_path` target. Restarting prevents a process from silently mixing
/// adapters launched with different executables.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_set_executable_path(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
    executable_path: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let target = probe_configuration(
        runtime.clone(),
        app.clone(),
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::ExecutablePath {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot change its executable.",
            false,
        ));
    }

    let validated_path = executable_path
        .as_deref()
        .map(validate_executable_path)
        .transpose()?;
    let store = runtime.store.clone();
    let store_user_id = user_id.clone();
    let store_harness_id = harness_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .set_harness_executable_path(
                &store_user_id,
                &store_harness_id,
                validated_path.as_deref(),
                chrono::Utc::now().timestamp(),
            )
            .map_err(|_| {
                ServiceError::new(
                    "workspace_unavailable",
                    "The local workspace is unavailable.",
                    true,
                )
            })
    })
    .await
    .map_err(|_| ServiceError::internal())??;

    let restart_runtime = runtime.clone();
    tauri::async_runtime::spawn_blocking(move || restart_runtime.restart())
        .await
        .map_err(|_| ServiceError::internal())?;
    refresh_inventory(runtime, app, user_id, Some(harness_id)).await
}

/// Open only an adapter-declared configuration file or its parent folder.
///
/// A renderer path is never accepted. The adapter provides the location on the
/// typed seam, and it must remain inside the current user's home directory.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_open_configuration(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
) -> Result<(), ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let target =
        probe_configuration(runtime.inner().clone(), app, user_id, harness_id, target_id).await?;
    if target.kind != HarnessConfigurationTargetKind::File {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot be opened.",
            false,
        ));
    }
    let location = target.location.ok_or_else(|| {
        ServiceError::new(
            "harness_setting_unavailable",
            "This coding agent did not provide a configuration location.",
            true,
        )
    })?;
    open_harness_configuration_path(PathBuf::from(location)).await
}

/// Store or clear an adapter-declared API key in the operating system keychain.
///
/// No key is ever written to SQLite, emitted through IPC, included in an error,
/// or retained in React state after this command resolves. A host restart makes
/// the new key visible only to the matching Claude Code child process.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_set_api_key(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
    api_key: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let target = probe_configuration(
        runtime.clone(),
        app.clone(),
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::ApiKey || harness_id != "claude_code" {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot store an API key.",
            false,
        ));
    }
    let api_key = api_key.filter(|key| !key.is_empty());
    if api_key.as_deref().is_some_and(|key| key.len() > 16 * 1024) {
        return Err(ServiceError::new(
            "invalid_api_key",
            "This API key is too large.",
            false,
        ));
    }
    let keychain_user_id = user_id.clone();
    let keychain_harness_id = harness_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        set_harness_api_key(&keychain_user_id, &keychain_harness_id, api_key.as_deref())
    })
    .await
    .map_err(|_| ServiceError::internal())??;

    let restart_runtime = runtime.clone();
    tauri::async_runtime::spawn_blocking(move || restart_runtime.restart())
        .await
        .map_err(|_| ServiceError::internal())?;
    refresh_inventory(runtime, app, user_id, Some(harness_id)).await
}

/// Begin the vendor's own sign-in flow for a declared `sign_in` target.
///
/// The renderer supplies only a target identity. Rust maps that identity to a
/// fixed vendor command and owns its process group. There is no generic command
/// field and no terminal transcript to emulate as product UI.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_start_sign_in(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
) -> Result<(), ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let target = probe_configuration(
        runtime.clone(),
        app,
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::SignIn {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot start sign-in.",
            false,
        ));
    }
    let executable = {
        let store = runtime.store.clone();
        let paths =
            tauri::async_runtime::spawn_blocking(move || store.harness_executable_paths(&user_id))
                .await
                .map_err(|_| ServiceError::internal())?
                .map_err(|_| {
                    ServiceError::new(
                        "workspace_unavailable",
                        "The local workspace is unavailable.",
                        true,
                    )
                })?;
        paths
            .get(&harness_id)
            .cloned()
            .unwrap_or_else(|| harness_id.clone())
    };
    let args: Vec<OsString> = match harness_id.as_str() {
        // Device auth is Codex's own browser flow. No provider credential is
        // sent through Exec or persisted by Exec.
        "codex" => vec!["login".into(), "--device-auth".into()],
        _ => {
            return Err(ServiceError::new(
                "harness_setting_unavailable",
                "This coding agent does not support sign-in from Exec yet.",
                false,
            ))
        }
    };
    tauri::async_runtime::spawn(async move {
        let _ = crate::operation::process::run(
            crate::operation::process::ProcessSpec::new(
                executable,
                crate::operation::policy::HARNESS_AUTH,
            )
            .args(args)
            .output_limit_bytes(64 * 1024),
            None,
        )
        .await;
    });
    Ok(())
}

async fn probe_configuration(
    runtime: Arc<HarnessHostRuntime>,
    app: AppHandle,
    user_id: String,
    harness_id: String,
    target_id: String,
) -> Result<super::protocol::HarnessConfigurationTarget, ServiceError> {
    let response = runtime
        .request(
            app,
            user_id,
            HarnessRequest::ConfigurationProbeRequest(ConfigurationProbeRequest {
                harness_id: HarnessId(harness_id),
                op: "configuration.probe".into(),
                target_id,
            }),
        )
        .await?;
    match response {
        HarnessResponse::ConfigurationProbeResult(ConfigurationProbeResult { target, .. }) => {
            Ok(target)
        }
        _ => Err(unexpected_response()),
    }
}

fn validate_configuration_ids(harness_id: &str, target_id: &str) -> Result<(), ServiceError> {
    if harness_id.is_empty()
        || harness_id.len() > 128
        || target_id.is_empty()
        || target_id.len() > 128
    {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "Choose a coding agent setting offered by this agent.",
            false,
        ));
    }
    Ok(())
}

fn validate_executable_path(path: &str) -> Result<String, ServiceError> {
    if path.is_empty() || path.len() > 4_096 {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "Choose a valid coding agent executable.",
            false,
        ));
    }
    let candidate = Path::new(path);
    if !candidate.is_absolute() {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "Choose an absolute path to the coding agent executable.",
            false,
        ));
    }
    let canonical = candidate.canonicalize().map_err(|_| {
        ServiceError::new(
            "invalid_executable_path",
            "The selected coding agent executable could not be found.",
            false,
        )
    })?;
    if !canonical.is_file() || !is_executable(&canonical) {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "The selected file is not an executable coding agent.",
            false,
        ));
    }
    canonical.into_os_string().into_string().map_err(|_| {
        ServiceError::new(
            "invalid_executable_path",
            "The selected executable path is not supported.",
            false,
        )
    })
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

async fn open_harness_configuration_path(path: PathBuf) -> Result<(), ServiceError> {
    let home = std::env::var_os("HOME").map(PathBuf::from).ok_or_else(|| {
        ServiceError::new(
            "harness_setting_unavailable",
            "Your home folder is unavailable.",
            true,
        )
    })?;
    if !path.is_absolute() || !path.starts_with(&home) {
        return Err(ServiceError::new(
            "harness_setting_unavailable",
            "This coding agent configuration is unavailable.",
            true,
        ));
    }
    let destination = if path.exists() {
        path
    } else {
        path.parent().map(Path::to_path_buf).ok_or_else(|| {
            ServiceError::new(
                "harness_setting_unavailable",
                "This coding agent configuration is unavailable.",
                true,
            )
        })?
    };
    #[cfg(target_os = "windows")]
    {
        return crate::windows_shell::open_path(destination.as_os_str()).map_err(|_| {
            ServiceError::new(
                "harness_setting_unavailable",
                "The coding agent configuration could not be opened.",
                true,
            )
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let (program, args): (&str, Vec<OsString>) = ("open", vec![destination.into_os_string()]);
        #[cfg(not(target_os = "macos"))]
        let (program, args): (&str, Vec<OsString>) =
            ("xdg-open", vec![destination.into_os_string()]);
        crate::operation::process::run(
            crate::operation::process::ProcessSpec::new(
                program,
                crate::operation::policy::FINITE_GIT,
            )
            .args(args)
            .output_limit_bytes(64 * 1024),
            None,
        )
        .await
        .map(|_| ())
        .map_err(|_| {
            ServiceError::new(
                "harness_setting_unavailable",
                "The coding agent configuration could not be opened.",
                true,
            )
        })
    }
}

fn harness_api_key(user_id: &str, harness_id: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(
        "com.exec.app",
        &harness_keychain_account(user_id, harness_id),
    )
    .map_err(|_| "credential store unavailable".to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("credential store unavailable".into()),
    }
}

fn set_harness_api_key(
    user_id: &str,
    harness_id: &str,
    api_key: Option<&str>,
) -> Result<(), ServiceError> {
    let entry = keyring::Entry::new(
        "com.exec.app",
        &harness_keychain_account(user_id, harness_id),
    )
    .map_err(|_| keychain_unavailable())?;
    match api_key {
        Some(api_key) => entry
            .set_password(api_key)
            .map_err(|_| keychain_unavailable()),
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(keychain_unavailable()),
        },
    }
}

fn harness_keychain_account(user_id: &str, harness_id: &str) -> String {
    format!("harness-api-key:{user_id}:{harness_id}")
}

fn keychain_unavailable() -> ServiceError {
    ServiceError::new(
        "keychain_unavailable",
        "The system keychain is unavailable. Try again after unlocking it.",
        true,
    )
}

/// Create a durable conversation first, then create its native counterpart.
/// The renderer provides only stable ids and a selected model; Rust resolves
/// the active worktree and user ownership from SQLite.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_create(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let thread = owned_thread(runtime.store.clone(), user_id.clone(), thread_id.clone()).await?;
    let conversation_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();

    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_thread_id = thread_id.clone();
    let binding_harness_id = harness_id.clone();
    let expected_harness_id = harness_id.clone();
    let binding_model_id = model_id.clone();
    let binding_conversation_id = conversation_id.clone();
    run_ledger(move || {
        binding_store.create_conversation_binding(NewConversationBinding {
            id: &binding_conversation_id,
            thread_id: &binding_thread_id,
            user_id: &binding_user_id,
            title: "New conversation",
            title_source: "generated",
            harness_id: &binding_harness_id,
            selected_model_id: binding_model_id.as_deref(),
            adapter_version: None,
            now,
        })
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                harness_id: HarnessId(harness_id),
                model_id,
                op: "session.create".into(),
                session_id: conversation_id.clone(),
                thread_id,
                worktree_path: thread.worktree_path,
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            mark_conversation_failed(runtime.store.clone(), user_id, conversation_id).await;
            return Err(unexpected_response());
        }
        Err(error) => {
            mark_conversation_failed(runtime.store.clone(), user_id, conversation_id).await;
            return Err(error);
        }
    };
    ensure_ready_binding(&ready, &conversation_id, &expected_harness_id)?;

    let bind_store = runtime.store.clone();
    let bind_user_id = user_id;
    let bind_conversation_id = conversation_id;
    let native_session_id = ready.binding.native_session_id.clone();
    let selected_model_id = ready.binding.model_id.clone();
    let adapter_version = ready.binding.adapter_version.clone();
    run_ledger(move || {
        bind_store.bind_native_session(
            &bind_user_id,
            &bind_conversation_id,
            native_session_id.as_deref(),
            selected_model_id.as_deref(),
            Some(&adapter_version),
            chrono::Utc::now().timestamp(),
        )
    })
    .await?;
    Ok(ready)
}

/// Resume a conversation using only its durable binding. The renderer cannot
/// choose a different worktree, harness, or native session id.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_resume(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding = run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;
    let native_session_id = match binding.native_session_id.clone() {
        Some(native_session_id) => native_session_id,
        None => {
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(ServiceError::new(
                "harness_session_unavailable",
                "This coding conversation cannot be resumed.",
                false,
            ));
        }
    };
    let thread = owned_thread(
        runtime.store.clone(),
        user_id.clone(),
        binding.thread_id.clone(),
    )
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionResumeRequest(SessionResumeRequest {
                harness_id: HarnessId(binding.harness_id.clone()),
                model_id: binding.selected_model_id.clone(),
                native_session_id,
                op: "session.resume".into(),
                session_id: conversation_id.clone(),
                thread_id: binding.thread_id,
                worktree_path: thread.worktree_path,
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(unexpected_response());
        }
        Err(error) => {
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(error);
        }
    };
    if let Err(error) = ensure_ready_binding(&ready, &conversation_id, &binding.harness_id) {
        mark_conversation_failed(
            runtime.store.clone(),
            user_id.clone(),
            conversation_id.clone(),
        )
        .await;
        return Err(error);
    }

    let bind_store = runtime.store.clone();
    let adapter_version = ready.binding.adapter_version.clone();
    let selected_model_id = ready.binding.model_id.clone();
    let native_session_id = ready.binding.native_session_id.clone();
    run_ledger(move || {
        bind_store.bind_native_session(
            &user_id,
            &conversation_id,
            native_session_id.as_deref(),
            selected_model_id.as_deref(),
            Some(&adapter_version),
            chrono::Utc::now().timestamp(),
        )
    })
    .await?;
    Ok(ready)
}

/// Append the exact human task before asking the native harness to act. A
/// failure is visible in the durable turn record and never silently loses work.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_send(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    text: String,
) -> Result<AcknowledgedResult, ServiceError> {
    if text.trim().is_empty() {
        return Err(ServiceError::new(
            "empty_task",
            "Enter a task before sending it.",
            false,
        ));
    }
    if text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }

    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding = run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;

    let item_id = Uuid::new_v4().to_string();
    let turn_id = Uuid::new_v4().to_string();
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_text = text.clone();
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        append_store.append_item(AppendItem {
            id: &item_id,
            conversation_id: &append_conversation_id,
            user_id: &append_user_id,
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some(&append_text),
            payload_json: None,
            now,
        })?;
        append_store.begin_turn(NewTurn {
            id: &append_turn_id,
            conversation_id: &append_conversation_id,
            user_item_id: &item_id,
            native_turn_id: None,
            harness_id: &append_harness_id,
            model_id: append_model_id.as_deref(),
            adapter_version: append_adapter_version.as_deref(),
            now,
        })?;
        Ok(())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionSendRequest(SessionSendRequest {
                op: "session.send".into(),
                session_id: conversation_id,
                text,
            }),
        )
        .await;
    match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => Ok(result),
        Ok(_) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(unexpected_response())
        }
        Err(error) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(error)
        }
    }
}

/// Cooperatively stop the active native turn for one owned conversation.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_interrupt(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let owned_conversation_id = conversation_id.clone();
    run_ledger(move || {
        store
            .conversation_binding(&binding_user_id, &owned_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
            .map(|_| ())
    })
    .await?;

    match runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionInterruptRequest(SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: conversation_id,
            }),
        )
        .await?
    {
        HarnessResponse::AcknowledgedResult(result) => Ok(result),
        _ => Err(unexpected_response()),
    }
}

/// Close one owned native session and retire its local sequence state.
///
/// Closing is terminal from the renderer's perspective even when the remote
/// process has already disappeared, so the durable binding cannot remain
/// writable or leak its sequence guard entry after a tab is dismissed.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_close(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let owned_conversation_id = conversation_id.clone();
    run_ledger(move || {
        store
            .conversation_binding(&binding_user_id, &owned_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
            .map(|_| ())
    })
    .await?;

    let response = runtime
        .request_if_running(
            &user_id,
            HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: conversation_id.clone(),
            }),
        )
        .await;

    runtime.forget_session(&conversation_id);
    let store = runtime.store.clone();
    let closed_conversation_id = conversation_id;
    let acknowledgement_session_id = closed_conversation_id.clone();
    run_ledger(move || {
        store.set_conversation_state(
            &user_id,
            &closed_conversation_id,
            ConversationState::Closed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await?;

    match response {
        Some(Ok(HarnessResponse::AcknowledgedResult(result))) => Ok(result),
        Some(Ok(_)) => Err(unexpected_response()),
        Some(Err(error)) => Err(error),
        None => Ok(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(acknowledgement_session_id),
        }),
    }
}

/// Invoke a harness-declared slash command. Rust records the exact native token
/// the person chose, while the Harness Host remains the authority that decides
/// whether that command is executable for this session.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_invoke_command(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    command_id: String,
    command_slash: String,
    argument_text: Option<String>,
) -> Result<AcknowledgedResult, ServiceError> {
    if command_id.is_empty() || command_id.len() > 256 {
        return Err(ServiceError::new(
            "invalid_command",
            "Choose a command offered by the coding agent.",
            false,
        ));
    }
    if argument_text
        .as_deref()
        .is_some_and(|text| text.len() > crate::store::ledger::MAX_TEXT_BYTES)
    {
        return Err(ServiceError::new(
            "command_too_large",
            "This command input is too large.",
            false,
        ));
    }
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding = run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;

    let command_text = native_command_text(&command_slash, argument_text.as_deref())?;
    let item_id = Uuid::new_v4().to_string();
    let turn_id = Uuid::new_v4().to_string();
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        append_store.append_item(AppendItem {
            id: &item_id,
            conversation_id: &append_conversation_id,
            user_id: &append_user_id,
            source: ItemSource::User,
            kind: ItemKind::Command,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some(&command_text),
            payload_json: None,
            now,
        })?;
        append_store.begin_turn(NewTurn {
            id: &append_turn_id,
            conversation_id: &append_conversation_id,
            user_item_id: &item_id,
            native_turn_id: None,
            harness_id: &append_harness_id,
            model_id: append_model_id.as_deref(),
            adapter_version: append_adapter_version.as_deref(),
            now,
        })?;
        Ok(())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionInvokeCommandRequest(SessionInvokeCommandRequest {
                argument_text,
                command_id,
                command_slash,
                op: "session.invoke_command".into(),
                session_id: binding.id,
            }),
        )
        .await;
    match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => Ok(result),
        Ok(_) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(unexpected_response())
        }
        Err(error) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(error)
        }
    }
}

/// Produces the transcript text from the native command token the composer
/// selected. The internal adapter ID authorizes execution but must never leak
/// into a person's conversation history.
fn native_command_text(
    command_slash: &str,
    argument_text: Option<&str>,
) -> Result<String, ServiceError> {
    if command_slash.len() < 2
        || command_slash.len() > 256
        || !command_slash.starts_with('/')
        || command_slash.chars().any(char::is_whitespace)
    {
        return Err(ServiceError::new(
            "invalid_command",
            "Choose a command offered by the coding agent.",
            false,
        ));
    }

    Ok(argument_text.filter(|text| !text.is_empty()).map_or_else(
        || command_slash.to_owned(),
        |text| format!("{command_slash} {text}"),
    ))
}

/// Answer a pending native approval or question.
///
/// The renderer can only address a request in a conversation it owns.
/// Rust preserves the adapter-specific response object exactly, forwards it on
/// the bridge priority lane, then records the human decision in the ledger.
/// The deterministic native-event id makes a retry after an ambiguous IPC
/// result durable only once.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_respond(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    native_request_id: String,
    response: Value,
) -> Result<AcknowledgedResult, ServiceError> {
    if native_request_id.trim().is_empty() || native_request_id.len() > 256 {
        return Err(ServiceError::new(
            "invalid_decision",
            "Choose one of the options requested by the coding agent.",
            false,
        ));
    }
    let response_object = response.as_object().cloned().ok_or_else(|| {
        ServiceError::new(
            "invalid_decision",
            "This response could not be sent to the coding agent.",
            false,
        )
    })?;
    let payload_json = serde_json::to_string(&serde_json::json!({
        "nativeRequestId": native_request_id,
        "response": response,
    }))
    .map_err(|_| {
        ServiceError::new(
            "invalid_decision",
            "This response could not be recorded.",
            false,
        )
    })?;
    if payload_json.len() > crate::store::ledger::MAX_PAYLOAD_BYTES {
        return Err(ServiceError::new(
            "decision_too_large",
            "This response is too large to send.",
            false,
        ));
    }

    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
            .map(|_| ())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionRespondRequest(SessionRespondRequest {
                native_request_id: native_request_id.clone(),
                op: "session.respond".into(),
                response: StringUnknownRecord(response_object),
                session_id: conversation_id.clone(),
            }),
        )
        .await;
    let acknowledged = match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => result,
        Ok(_) => return Err(unexpected_response()),
        Err(error) => return Err(error),
    };

    let response_item_id = Uuid::new_v4().to_string();
    let native_event_id = format!("response:{native_request_id}");
    let response_text = decision_text(&payload_json);
    let append_store = runtime.store.clone();
    let append_conversation_id = conversation_id;
    run_ledger(move || {
        append_store
            .append_item(AppendItem {
                id: &response_item_id,
                conversation_id: &append_conversation_id,
                user_id: &user_id,
                source: ItemSource::User,
                kind: ItemKind::ApprovalResponse,
                native_event_id: Some(&native_event_id),
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: response_text.as_deref(),
                payload_json: Some(&payload_json),
                now: chrono::Utc::now().timestamp(),
            })
            .map(|_| ())
    })
    .await?;

    Ok(acknowledged)
}

/// Preserve a person's free-form answer as searchable text when the selected
/// native harness accepts one. Approval selections remain in bounded metadata,
/// because their option ids are adapter protocol rather than conversation text.
fn decision_text(payload_json: &str) -> Option<String> {
    serde_json::from_str::<Value>(payload_json)
        .ok()?
        .get("response")?
        .get("answer")?
        .as_str()
        .filter(|answer| !answer.is_empty())
        .map(ToOwned::to_owned)
}

/// Read a harness-bound conversation from the append-only ledger.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_conversation_snapshot(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    after_sequence: Option<i64>,
) -> Result<HarnessConversationSnapshot, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let store = runtime.inner().store.clone();
    run_ledger(move || {
        let binding = store
            .conversation_binding(&user_id, &conversation_id)?
            .ok_or(LedgerError::UnknownConversation)?;
        let items = store.conversation_timeline(
            &user_id,
            &conversation_id,
            after_sequence.unwrap_or(0).max(0),
            1_000,
        )?;
        Ok(HarnessConversationSnapshot { binding, items })
    })
    .await
}

/// List the durable Harness Host conversations that belong to one worktree.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_thread_conversations(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    thread_id: String,
) -> Result<HarnessThreadConversations, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let store = runtime.inner().store.clone();
    let conversations =
        run_ledger(move || store.thread_conversations(&user_id, &thread_id)).await?;
    Ok(HarnessThreadConversations { conversations })
}

/// Restore only the conversation selected by the thread's durable pointer.
///
/// This intentionally differs from `harness_thread_conversations`, which is
/// a chooser-oriented list. Worktree entry must not infer the active chat from
/// timestamp order because a thread may contain several harness conversations.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_thread_restore(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    thread_id: String,
) -> Result<HarnessThreadRestore, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let store = runtime.inner().store.clone();
    let conversation = run_ledger(move || {
        store
            .thread_last_active_restore(&user_id, &thread_id, 1_000)
            .map(|restore| {
                restore.map(|restore| HarnessConversationSnapshot {
                    binding: restore.binding,
                    items: restore.items,
                })
            })
    })
    .await?;
    Ok(HarnessThreadRestore { conversation })
}

fn service_error(error: RequestError) -> ServiceError {
    ServiceError::new(
        "harness_request_failed",
        error.user_message(),
        error.retryable(),
    )
}

fn authenticated_user(auth: &crate::auth::AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        ServiceError::new(
            "authentication_required",
            "Sign in to use coding agents.",
            false,
        )
    })
}

fn validate_harness_selection(
    harness_id: &str,
    model_id: Option<&str>,
) -> Result<(), ServiceError> {
    if harness_id.is_empty() || harness_id.len() > 128 {
        return Err(ServiceError::new(
            "invalid_harness",
            "Choose an available coding agent.",
            false,
        ));
    }
    if model_id.is_some_and(|model| model.is_empty() || model.len() > 256) {
        return Err(ServiceError::new(
            "invalid_model",
            "Choose a model offered by the coding agent.",
            false,
        ));
    }
    Ok(())
}

async fn owned_thread(
    store: Arc<Store>,
    user_id: String,
    thread_id: String,
) -> Result<crate::store::Thread, ServiceError> {
    tauri::async_runtime::spawn_blocking(move || store.thread(&user_id, &thread_id))
        .await
        .map_err(|_| ServiceError::internal())?
        .map_err(|_| {
            ServiceError::new(
                "workspace_unavailable",
                "The local workspace is unavailable.",
                true,
            )
        })?
        .ok_or_else(|| {
            ServiceError::new(
                "thread_unavailable",
                "Choose an active worktree before starting a coding conversation.",
                false,
            )
        })
}

async fn run_ledger<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, LedgerError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| ServiceError::internal())?
        .map_err(ledger_error)
}

fn ledger_error(error: LedgerError) -> ServiceError {
    match error {
        LedgerError::UnknownConversation | LedgerError::NotOwned => ServiceError::new(
            "conversation_unavailable",
            "This coding conversation is no longer available.",
            false,
        ),
        LedgerError::TooLarge { .. } => ServiceError::new(
            "content_too_large",
            "This content is too large to store in the conversation.",
            false,
        ),
        LedgerError::Database(_) => ServiceError::new(
            "workspace_unavailable",
            "The local workspace is unavailable.",
            true,
        ),
    }
}

fn ensure_ready_binding(
    ready: &SessionReadyResult,
    expected_conversation_id: &str,
    expected_harness_id: &str,
) -> Result<(), ServiceError> {
    if ready.binding.session_id != expected_conversation_id
        || ready.binding.harness_id.0 != expected_harness_id
    {
        return Err(ServiceError::new(
            "harness_response_invalid",
            "The coding agent returned an invalid session.",
            true,
        ));
    }
    Ok(())
}

async fn mark_conversation_failed(store: Arc<Store>, user_id: String, conversation_id: String) {
    let _ = run_ledger(move || {
        store.set_conversation_state(
            &user_id,
            &conversation_id,
            ConversationState::Failed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await;
}

async fn complete_failed_turn(store: Arc<Store>, turn_id: String) {
    let _ = run_ledger(move || {
        store.complete_turn(
            &turn_id,
            TurnTerminalState::Failed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await;
}

fn unexpected_response() -> ServiceError {
    ServiceError::new(
        "harness_response_invalid",
        "The coding agent returned an invalid response.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_errors_are_exposed_as_user_safe_service_errors() {
        let error = service_error(RequestError::TimedOut);
        assert_eq!(error.code, "harness_request_failed");
        assert_eq!(error.message, "The coding agent did not respond in time.");
        assert!(error.retryable);
    }

    #[test]
    fn command_history_uses_the_native_slash_token_not_the_internal_id() {
        assert_eq!(
            native_command_text("/compact", Some("focus on tests")).unwrap(),
            "/compact focus on tests"
        );
        assert_eq!(native_command_text("/compact", None).unwrap(), "/compact");
        assert!(native_command_text("claude:compact", None).is_err());
    }
}
