//! Session launch, credential bridge, and deterministic teardown/patch export for `SandboxPerRun`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::auth_session::AccountLease;
use exec_domain::loops::settings::IsolationMode;
use exec_domain::sessions::effects::SpawnRequest;
use exec_domain::store::Store;

use super::credentials::HostCredentialBridge;
use super::ledger;
use super::mcp_bridge::ScopedMcpBridge;
use super::output_fs::Directory;
use super::podman::{PodmanContainer, PodmanRunSpec};
use super::preflight::{self, SandboxError};
use super::proxy::{ProxyConfig, ScopedSandboxProxy};
use super::settlement::{settle_outputs, SandboxOutputs};
use super::turn_process::SandboxTurn;
use super::SandboxManager;
pub(super) struct ActiveSandboxSession {
    pub(super) user_id: String,
    pub(super) run_id: String,
    pub(super) repository_path: Option<PathBuf>,
    pub(super) seeded_mcp_json: bool,
    pub(super) harness_id: String,
    pub(super) model_id: Option<String>,
    pub(super) mcp_token: String,
    pub(super) scratch_dir: PathBuf,
    pub(super) scratch_workspace: PathBuf,
    pub(super) _proxy: ScopedSandboxProxy,
    pub(super) _mcp_bridge: ScopedMcpBridge,
    pub(super) turn: Option<SandboxTurn>,
    pub(super) container: PodmanContainer,
    pub(super) deadline_at_ms: i64,
    pub(super) is_worker: bool,
    pub(super) workspace_read_only: bool,
}

pub(super) fn launch_sandbox_session(
    mgr: &SandboxManager,
    request: &SpawnRequest,
    existing_token: Option<&str>,
    workspace_read_only: bool,
    lease: Option<&AccountLease>,
) -> Result<ActiveSandboxSession, SandboxError> {
    let iso = request
        .isolation
        .as_ref()
        .filter(|i| i.mode == IsolationMode::SandboxPerRun)
        .ok_or_else(|| SandboxError::unavailable("missing sandbox isolation spec"))?;
    let verified = preflight::verify(&iso.profile).inspect_err(|_| {
        exec_runtime_metrics::inc(
            exec_runtime_metrics::SSH_SANDBOX_RUNS_TOTAL,
            &[("outcome", "unavailable")],
        );
    })?;
    let run_id = iso
        .run_id
        .clone()
        .or_else(|| request.capability.run_id.clone())
        .unwrap_or_else(|| request.conversation_id.clone());
    let is_worker = existing_token.is_some();
    let scratch_ws = PathBuf::from(&request.worktree_path);
    if !mgr.is_scratch_workspace(&scratch_ws) {
        return Err(SandboxError::unavailable(
            "sandbox workspace path is invalid",
        ));
    }
    let scratch_dir = super::workspace::baseline_dir(&scratch_ws)
        .map_err(|_| SandboxError::unavailable("sandbox scratch path is invalid"))?
        .to_path_buf();
    super::workspace::require_baseline(&scratch_ws)
        .map_err(|_| SandboxError::unavailable("sandbox workspace baseline is missing"))?;
    let (now_sec, now_ms) = (
        chrono::Utc::now().timestamp(),
        chrono::Utc::now().timestamp_millis(),
    );
    let creds = Arc::new(HostCredentialBridge::new(
        &request.user_id,
        mgr.secrets.clone(),
        &mgr.data_root,
        request.capability.deadline_at_ms,
        now_ms,
    ));
    let proxy_cfg = ProxyConfig {
        deadline_at_ms: request.capability.deadline_at_ms,
        pinned_model: request.model_id.clone(),
        cloud_api_upstream: creds.cloud_api_upstream(),
        ..ProxyConfig::default()
    };
    let proxy = mgr
        .runtime
        .block_on(ScopedSandboxProxy::start(
            &scratch_dir.join("inference.sock"),
            proxy_cfg,
            creds,
        ))
        .map_err(SandboxError::Execution)?;
    let thread = mgr
        .store
        .thread(&request.user_id, &request.thread_id)
        .ok()
        .flatten();
    let repo_path = thread
        .as_ref()
        .and_then(|t| t.repository_id.as_deref())
        .and_then(|rid| mgr.store.repository(&request.user_id, rid).ok().flatten())
        .map(|r| PathBuf::from(r.path));
    let loop_id = if is_worker {
        mgr.store
            .classify_session_loop_context(
                &request.user_id,
                &request.thread_id,
                Some(&request.conversation_id),
                Some(&run_id),
            )
            .map_err(SandboxError::Execution)?
            .0
    } else {
        thread.and_then(|t| t.loop_info.map(|l| l.loop_id))
    };
    let seeded_mcp_json = Directory::open(&scratch_ws, false)
        .and_then(|workspace| {
            workspace.write_new(
                ".mcp.json",
                br#"{"mcpServers":{"exec":{"command":"/usr/local/bin/exec-mcp","args":[]}}}"#,
            )
        })
        .map_err(|_| SandboxError::Execution("Could not seed sandbox tool settings.".into()))?;
    let mcp_sock = scratch_dir.join("mcp.sock");
    let mcp_bridge = ScopedMcpBridge::bind_for_workspace(
        mcp_sock.clone(),
        mgr.data_root.join(crate::mcp::SOCKET_NAME),
        mgr.store.clone(),
        request.user_id.clone(),
        loop_id,
        workspace_read_only,
    )
    .map_err(SandboxError::Execution)?;
    let container = PodmanContainer::start(&PodmanRunSpec {
        run_id: if is_worker {
            super::worker::worker_container_key(&request.conversation_id)
        } else {
            run_id.clone()
        },
        image: &verified,
        scratch_workspace: scratch_ws.clone(),
        workspace_read_only,
        mcp_socket_path: mcp_bridge.socket_path().to_path_buf(),
        inference_socket_path: proxy.socket_path().to_path_buf(),
        claude_base_url: proxy.container_base_url("anthropic"),
        openai_base_url: proxy.container_base_url("openai"),
        sandbox_token: proxy.sandbox_token().to_owned(),
    })?;
    let cid = container.container_id().to_owned();
    mgr.validate_runner_launch(lease)?;
    let mcp_token = match existing_token {
        Some(secret) => secret.to_owned(),
        None => ledger::create_and_issue_capability(&mgr.store, request, now_sec, now_ms)?,
    };
    if let Err(error) = ledger::bind_container_session(&mgr.store, request, &cid, now_sec) {
        if !is_worker
            && mgr
                .store
                .revoke_conversation_capability(&request.conversation_id, now_ms)
                .is_err()
        {
            tracing::warn!(target: "sandbox", code = "bind_capability_revoke_failed", "Could not clear sandbox conversation access");
        }
        return Err(error);
    }

    if !is_worker {
        let _ = mgr.store.record_run_sandbox_container(
            &request.user_id,
            &run_id,
            &cid,
            Some(&verified.digest()),
            now_ms,
        );
    }
    Ok(ActiveSandboxSession {
        user_id: request.user_id.clone(),
        run_id,
        repository_path: repo_path,
        seeded_mcp_json,
        harness_id: request.harness_id.clone(),
        model_id: request.model_id.clone(),
        mcp_token,
        scratch_dir,
        scratch_workspace: scratch_ws,
        _proxy: proxy,
        _mcp_bridge: mcp_bridge,
        turn: None,
        container,
        deadline_at_ms: request.capability.deadline_at_ms,
        is_worker,
        workspace_read_only,
    })
}

pub(super) fn finish_and_export(
    store: &Store,
    exports_root: &Path,
    conversation_id: &str,
    mut session: ActiveSandboxSession,
    remove_scratch: bool,
    now_ms: i64,
    runtime: &tokio::runtime::Handle,
) -> bool {
    if let Some(turn) = &session.turn {
        turn.request_stop();
    }
    runtime.block_on(session._proxy.shutdown());
    session._mcp_bridge.shutdown();
    let stopped = session.container.teardown();
    let turn_settled = session
        .turn
        .take()
        .is_none_or(|turn| runtime.block_on(turn.join()));
    if !turn_settled {
        tracing::warn!(target: "sandbox", code = "turn_join_failed", "Could not settle sandbox agent turn");
    }
    if stopped
        && session.seeded_mcp_json
        && Directory::open(&session.scratch_workspace, false)
            .and_then(|workspace| workspace.remove_file(".mcp.json"))
            .is_err_and(|error| error.kind() != std::io::ErrorKind::NotFound)
    {
        tracing::warn!(target: "sandbox", code = "sandbox_tool_settings_cleanup_failed", "Could not clear sandbox tool settings");
    }
    if session.is_worker {
        // The orchestration ledger owns worker tool access and the worker's
        // workspace. Parent Run export fields belong exclusively to the root.
        return stopped && turn_settled;
    }
    settle_outputs(
        store,
        exports_root,
        conversation_id,
        SandboxOutputs {
            user_id: &session.user_id,
            run_id: &session.run_id,
            scratch_dir: &session.scratch_dir,
            workspace: &session.scratch_workspace,
            repository: session.repository_path.as_deref(),
        },
        stopped,
        remove_scratch && turn_settled,
        now_ms,
    );
    stopped && turn_settled
}
