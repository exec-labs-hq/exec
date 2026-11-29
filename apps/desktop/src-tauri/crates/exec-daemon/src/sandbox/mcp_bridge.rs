//! Scoped per-run MCP Unix socket bridge mounting only built-in tools and active grants.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use exec_domain::store::loops::LoopMcpGrant;
use exec_domain::store::Store;
use exec_mcp_protocol::tool::Effect;
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{watch, Mutex};

use super::mcp_frame::{read_frame, write_frame};
use super::relay_server::serve;
use super::relay_socket::RelaySocket;

pub struct ScopedMcpBridge {
    socket: RelaySocket,
    stop: watch::Sender<bool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

struct RelayScope {
    upstream: PathBuf,
    store: Arc<Store>,
    user_id: String,
    loop_id: Option<String>,
    workspace_read_only: bool,
}

impl ScopedMcpBridge {
    pub fn bind(
        requested_path: PathBuf,
        upstream_mcp_socket: PathBuf,
        store: Arc<Store>,
        user_id: String,
        loop_id: Option<String>,
    ) -> Result<Self, String> {
        Self::bind_for_workspace(
            requested_path,
            upstream_mcp_socket,
            store,
            user_id,
            loop_id,
            false,
        )
    }

    pub(super) fn bind_for_workspace(
        requested_path: PathBuf,
        upstream_mcp_socket: PathBuf,
        store: Arc<Store>,
        user_id: String,
        loop_id: Option<String>,
        workspace_read_only: bool,
    ) -> Result<Self, String> {
        let socket = RelaySocket::prepare(&requested_path)?;
        let listener = std::os::unix::net::UnixListener::bind(socket.path())
            .map_err(|_| "mcp_relay_bind_failed")?;
        socket.set_permissions()?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "mcp_relay_nonblock_failed")?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "mcp_relay_runtime_failed")?;
        let listener = {
            let _enter = runtime.enter();
            UnixListener::from_std(listener).map_err(|_| "mcp_relay_start_failed")?
        };
        let (stop, stop_rx) = watch::channel(false);
        let scope = Arc::new(RelayScope {
            upstream: upstream_mcp_socket,
            store,
            user_id,
            loop_id: loop_id.filter(|_| !workspace_read_only),
            workspace_read_only,
        });
        let worker = std::thread::Builder::new()
            .name("exec-sbx-mcp".into())
            .spawn(move || {
                runtime.block_on(async move {
                    serve(
                        stop_rx,
                        || listener.accept(),
                        |stream| {
                            let scope = scope.clone();
                            async move { relay_filtered_mcp(stream, &scope).await }
                        },
                    )
                    .await;
                });
            })
            .map_err(|_| "mcp_relay_thread_failed")?;
        Ok(Self {
            socket,
            stop,
            worker: Some(worker),
        })
    }

    pub fn socket_path(&self) -> &Path {
        self.socket.path()
    }

    pub fn shutdown(&mut self) {
        let _ = self.stop.send(true);
        if let Some(handle) = self.worker.take() {
            if handle.join().is_err() {
                tracing::warn!(target: "sandbox", code = "mcp_relay_shutdown_failed", "Could not join sandbox MCP relay");
            }
        }
        self.socket.cleanup();
    }
}

impl Drop for ScopedMcpBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn sandbox_tool_denial_reason(
    tool_name: &str,
    grants: &[LoopMcpGrant],
) -> Option<&'static str> {
    if tool_name.starts_with("computer_") {
        return Some(
            "Computer use is unavailable inside an isolated sandbox container because no desktop display exists in the sandbox. Use browser_* tools for web pages, or run in a host worktree where Linux private-display computer use is supported and opted in.",
        );
    }
    if tool_name.starts_with("user_mcp.") {
        return Some(
            "Owner-configured MCP management tools are not permitted inside a sandboxed run.",
        );
    }
    let (server_id, effect) = tool_name.split_once("__")?;
    let allowed = grants.iter().any(|g| {
        g.revoked_at_ms.is_none()
            && g.server_id == server_id
            && g.allowed_effects.iter().any(|a| a == "*" || a == effect)
    });
    (!allowed).then_some("MCP tool is not granted to this sandboxed Loop.")
}

pub fn is_tool_admitted_for_sandbox(tool_name: &str, grants: &[LoopMcpGrant]) -> bool {
    sandbox_tool_denial_reason(tool_name, grants).is_none()
}

pub(super) fn read_only_tool_denial(tool: &str) -> Option<&'static str> {
    if tool.contains("__") {
        return Some("Custom Loop MCP tools are unavailable to a read-only worker.");
    }
    if !["artifact_", "canvas_", "video_"]
        .iter()
        .any(|prefix| tool.starts_with(prefix))
    {
        return None;
    }
    static WORKSPACE_READS: OnceLock<HashSet<String>> = OnceLock::new();
    let workspace_reads = WORKSPACE_READS.get_or_init(|| {
        use crate::remote_tools::{
            artifacts::read::artifact_descriptors, canvas_editor::studio_descriptors,
        };
        artifact_descriptors()
            .into_iter()
            .chain(studio_descriptors())
            .filter(|tool| tool.effect == Effect::Read)
            .map(|tool| tool.name)
            .collect()
    });
    (!workspace_reads.contains(tool))
        .then_some("This tool may write files and is unavailable to a read-only worker.")
}

async fn relay_filtered_mcp(mut client: UnixStream, scope: &RelayScope) -> io::Result<()> {
    let mut upstream = UnixStream::connect(&scope.upstream).await?;
    let (client_read, client_write) = client.split();
    let (upstream_read, mut upstream_write) = upstream.split();
    let client_write = Mutex::new(client_write);
    let request = async {
        let mut reader = BufReader::new(client_read);
        let mut frame = Vec::new();
        while read_frame(&mut reader, &mut frame).await? {
            if let Some(denial) = tool_denial_frame(&frame, scope) {
                write_frame(&mut *client_write.lock().await, &denial).await?;
            } else {
                write_frame(&mut upstream_write, &frame).await?;
            }
        }
        upstream_write.shutdown().await
    };
    let response = async {
        let mut reader = BufReader::new(upstream_read);
        let mut frame = Vec::new();
        while read_frame(&mut reader, &mut frame).await? {
            write_frame(&mut *client_write.lock().await, &frame).await?;
        }
        client_write.lock().await.shutdown().await
    };
    tokio::try_join!(request, response).map(|((), ())| ())
}

fn tool_denial_frame(frame: &[u8], scope: &RelayScope) -> Option<Vec<u8>> {
    let value = serde_json::from_slice::<serde_json::Value>(frame).ok()?;
    let tool = value
        .pointer("/params/name")
        .or_else(|| value.pointer("/tool"))
        .and_then(serde_json::Value::as_str)?;
    let reason = scope
        .workspace_read_only
        .then(|| read_only_tool_denial(tool))
        .flatten()
        .or_else(|| {
            let grants = if tool.contains("__") {
                scope
                    .loop_id
                    .as_deref()
                    .and_then(|id| scope.store.active_loop_mcp_grants(&scope.user_id, id).ok())
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            sandbox_tool_denial_reason(tool, &grants)
        })?;
    let id = value.get("id").unwrap_or(&serde_json::Value::Null);
    let mut response = serde_json::to_vec(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": -32600, "message": reason }
    }))
    .ok()?;
    response.push(b'\n');
    Some(response)
}
