use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_daemon::wire::WirePrincipal;
use exec_domain::reliability::ServiceError;
use exec_protocol::generated::UnaryOperationName;
use tauri::ipc::{Invoke, InvokeBody, InvokeError};
use tauri::{Manager, Wry};

use super::DaemonSupervisor;
use crate::auth::AuthService;

pub(crate) fn handles_core_unary(name: &str) -> bool {
    if matches!(
        name,
        "voice_realtime_record"
            | "usage_outbox_next"
            | "usage_outbox_settle"
            | "authorize_studio_worktree"
            | "authorize_studio_mcp"
            | "authorize_studio_worktrees"
            | "authorize_mcp_tool"
            | "retain_mcp_work"
            | "finish_mcp_work"
    ) {
        return false;
    }
    serde_json::from_value::<UnaryOperationName>(serde_json::Value::String(name.to_owned())).is_ok()
}

pub(crate) fn route_core_invoke(invoke: Invoke<Wry>) -> bool {
    let command = invoke.message.command().to_owned();
    if !handles_core_unary(&command) {
        return false;
    }
    let payload = match invoke.message.payload() {
        InvokeBody::Json(payload) => payload.clone(),
        InvokeBody::Raw(_) => {
            invoke.resolver.reject(ServiceError::new(
                "invalid_request",
                "The request payload could not be read.",
                false,
            ));
            return true;
        }
    };
    let webview = invoke.message.webview();
    let Some(supervisor) = webview.app_handle().try_state::<Arc<DaemonSupervisor>>() else {
        invoke.resolver.reject(engine_unavailable());
        return true;
    };
    let supervisor = supervisor.inner().clone();
    invoke.resolver.respond_async(async move {
        tauri::async_runtime::spawn_blocking(move || supervisor.call(command, payload))
            .await
            .map_err(|_| InvokeError::from(engine_unavailable()))?
            .map_err(InvokeError::from)
    });
    true
}

pub(super) fn current_principal(auth: &AuthService) -> Option<WirePrincipal> {
    auth.verified_principal_parts()
        .map(
            |(user_id, organization_id, organization_role)| WirePrincipal {
                user_id,
                user: auth.public_user(),
                organization_id,
                organization_role,
            },
        )
}

pub(super) fn request_key(payload: &serde_json::Value) -> String {
    ["idempotencyKey", "requestId", "batchId"]
        .into_iter()
        .filter_map(|key| payload.get(key).and_then(serde_json::Value::as_str))
        .find(|value| !value.is_empty() && value.len() <= 128)
        .unwrap_or("desktop-invoke")
        .to_owned()
}

pub(super) fn terminal_error(
    error: exec_protocol::TerminalError,
) -> Result<serde_json::Value, ServiceError> {
    let error = serde_json::to_value(error)
        .ok()
        .and_then(|value| value.pointer("/detail/service_error").cloned())
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_else(engine_unavailable);
    Err(error)
}

pub(super) fn daemon_binary() -> Result<PathBuf, ServiceError> {
    let executable = std::env::current_exe().map_err(|_| engine_unavailable())?;
    let sibling = bundled_daemon_path(&executable);
    if let Ok(binary) = valid_binary(sibling) {
        return Ok(binary);
    }
    debug_daemon_binary()
}

/// Resolve `exec-mcp`, the stdio MCP server every agent launches, beside the
/// daemon selected for this launch. Without it agents simply get no Exec tools.
pub(super) fn exec_mcp_path(daemon: &Path) -> Option<PathBuf> {
    valid_binary(bundled_exec_mcp_path(daemon)).ok()
}

fn bundled_daemon_path(executable: &Path) -> PathBuf {
    executable.with_file_name("execd")
}

fn bundled_exec_mcp_path(daemon: &Path) -> PathBuf {
    daemon.with_file_name("exec-mcp")
}

#[cfg(debug_assertions)]
fn debug_daemon_binary() -> Result<PathBuf, ServiceError> {
    let explicit = std::env::var_os("EXEC_DAEMON_BINARY");
    let cargo_target_dir = std::env::var_os("CARGO_TARGET_DIR");
    let cwd = std::env::current_dir().ok();
    resolve_debug_daemon_binary(
        explicit.as_deref(),
        cargo_target_dir.as_deref(),
        cwd.as_deref(),
        Path::new(env!("CARGO_MANIFEST_DIR")),
    )
}

#[cfg(debug_assertions)]
fn resolve_debug_daemon_binary(
    explicit: Option<&std::ffi::OsStr>,
    cargo_target_dir: Option<&std::ffi::OsStr>,
    cwd: Option<&Path>,
    manifest_dir: &Path,
) -> Result<PathBuf, ServiceError> {
    if let Some(path) = explicit.filter(|p| !p.is_empty()) {
        return valid_binary(PathBuf::from(path));
    }
    if let Some(dir) = cargo_target_dir.filter(|d| !d.is_empty()) {
        let dir_path = Path::new(dir);
        let target_root = if dir_path.is_absolute() {
            dir_path.to_path_buf()
        } else {
            cwd.unwrap_or(manifest_dir).join(dir_path)
        };
        // Fail closed when CARGO_TARGET_DIR is explicitly set so we never
        // silently launch a stale binary from src-tauri/target/debug/execd.
        return valid_binary(target_root.join("debug/execd"));
    }
    valid_binary(manifest_dir.join("target/debug/execd"))
}

#[cfg(not(debug_assertions))]
fn debug_daemon_binary() -> Result<PathBuf, ServiceError> {
    Err(engine_unavailable())
}

fn valid_binary(path: PathBuf) -> Result<PathBuf, ServiceError> {
    std::fs::symlink_metadata(&path)
        .ok()
        .filter(is_executable_regular_file)
        .map(|_| path)
        .ok_or_else(engine_unavailable)
}

fn is_executable_regular_file(metadata: &std::fs::Metadata) -> bool {
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub(super) fn engine_unavailable() -> ServiceError {
    ServiceError::new(
        "engine_unavailable",
        "Exec's local engine isn't responding. Your history is saved on this Mac.",
        true,
    )
}

pub(super) fn incompatible_engine() -> ServiceError {
    ServiceError::new(
        INCOMPATIBLE_ENGINE_VERSION,
        "A newer part of Exec is ready. Restart Exec to finish updating.",
        false,
    )
}

pub(super) const INCOMPATIBLE_ENGINE_VERSION: &str = "incompatible_engine_version";

pub(super) fn root_error() -> ServiceError {
    ServiceError::new(
        "workspace_root_unavailable",
        "Exec could not find its storage folder.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{bundled_daemon_path, bundled_exec_mcp_path, handles_core_unary};

    #[test]
    fn routes_core_unary_operations() {
        assert!(handles_core_unary("orchestration_list_active"));
        assert!(handles_core_unary("harness_artifact_open_local"));
        // Harness configuration and sign-in are daemon-owned core operations; the
        // desktop no longer registers them, so the router must claim them.
        assert!(handles_core_unary("harness_open_configuration"));
        assert!(handles_core_unary("harness_start_sign_in"));
        assert!(!handles_core_unary("pick_folder"));
        assert!(!handles_core_unary("harness_session_create"));
    }

    #[test]
    fn native_studio_authorization_is_not_forwarded_from_a_webview() {
        assert!(!handles_core_unary("voice_realtime_record"));
        assert!(!handles_core_unary("authorize_studio_worktree"));
        // Canonical 12.4: the two retained-call operations are native-only too, even though they are
        // generated core operations; a webview must never reach them with a UI-supplied call id.
        assert!(!handles_core_unary("authorize_studio_mcp"));
        assert!(!handles_core_unary("authorize_studio_worktrees"));
        assert!(!handles_core_unary("authorize_mcp_tool"));
        assert!(!handles_core_unary("retain_mcp_work"));
        assert!(!handles_core_unary("finish_mcp_work"));
    }

    #[test]
    fn native_accounting_settlement_is_not_forwarded_from_a_webview() {
        assert!(!handles_core_unary("usage_outbox_next"));
        assert!(!handles_core_unary("usage_outbox_settle"));
    }

    #[test]
    fn the_packaged_daemon_path_is_a_sibling_of_the_app_executable() {
        assert_eq!(
            bundled_daemon_path(Path::new("/Applications/Exec.app/Contents/MacOS/Exec")),
            Path::new("/Applications/Exec.app/Contents/MacOS/execd")
        );
    }

    #[test]
    fn the_mcp_stub_is_a_sibling_of_the_daemon() {
        assert_eq!(
            bundled_exec_mcp_path(Path::new("/Applications/Exec.app/Contents/MacOS/execd")),
            Path::new("/Applications/Exec.app/Contents/MacOS/exec-mcp")
        );
    }

    #[cfg(all(debug_assertions, unix))]
    #[test]
    fn debug_daemon_binary_honors_cargo_target_dir_and_refuses_stale_fallback() {
        use std::ffi::OsStr;
        use std::os::unix::fs::PermissionsExt;

        let root = std::env::temp_dir().join(format!("exec-routing-{}", uuid::Uuid::new_v4()));
        let cwd = root.join("caller-cwd");
        let manifest_dir = root.join("src-tauri");
        let relocated = cwd.join("relocated-target");
        let relocated_bin = relocated.join("debug/execd");
        let fallback_bin = manifest_dir.join("target/debug/execd");
        std::fs::create_dir_all(relocated_bin.parent().unwrap()).unwrap();
        std::fs::create_dir_all(fallback_bin.parent().unwrap()).unwrap();
        for bin in [&relocated_bin, &fallback_bin] {
            std::fs::write(bin, b"#!/bin/sh\n").unwrap();
            std::fs::set_permissions(bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        let found = super::resolve_debug_daemon_binary(
            Some(OsStr::new("")),
            Some(OsStr::new("relocated-target")),
            Some(&cwd),
            &manifest_dir,
        );
        assert_eq!(found.unwrap(), relocated_bin);

        let missing_relocated = super::resolve_debug_daemon_binary(
            None,
            Some(OsStr::new("empty-target")),
            Some(&cwd),
            &manifest_dir,
        );
        assert!(
            missing_relocated.is_err(),
            "must not silently fall back to stale manifest target/debug/execd when CARGO_TARGET_DIR is set"
        );

        let fallback = super::resolve_debug_daemon_binary(None, None, Some(&cwd), &manifest_dir);
        assert_eq!(fallback.unwrap(), fallback_bin);
        let _ = std::fs::remove_dir_all(&root);
    }
}
