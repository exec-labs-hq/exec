//! The brain the daemon owns and dispatches into.
//!
//! These are the same portable `exec-domain` services the desktop shell used
//! to hold as Tauri state. Holding them here, behind the transport, is the
//! whole point of the daemon: one process owns the writable brain and every
//! caller reaches it over the wire.

use std::sync::Arc;

use exec_domain::agent_sessions::{AgentSessionService, CodingHarnessUsageService};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::loops::schedule::runtime::LoopScheduleRuntime;
use exec_domain::paths::{PrivateRoots, VisibleRoots};
use exec_domain::pty::PtyManager;
use exec_domain::store::Store;
use exec_domain::tasks::TaskService;
use exec_domain::terminal_agents::TerminalAgentService;
use exec_domain::SystemClock;

use crate::capabilities::{DaemonCloudGateway, SessionAuthority};
use crate::operations::DaemonOperationRegistry;
use crate::subscribers::SubscriberRegistry;
use crate::wire_sink::DaemonEventSink;

/// Shared, connection-independent services. Cloned cheaply per connection.
#[derive(Clone)]
pub struct Services {
    pub store: Arc<Store>,
    pub ptys: Arc<PtyManager>,
    /// Installed relay captured at daemon startup; native launches require this exact runtime.
    pub mcp_command: Option<std::path::PathBuf>,
    pub harness: Arc<HarnessHostRuntime>,
    pub tasks: Arc<TaskService>,
    /// Local integration discovery and the ephemeral continuation tickets it
    /// owns belong to the daemon, alongside the Store they are validated
    /// against. Keeping them here prevents a desktop restart from producing a
    /// second catalog or losing a ticket while the daemon remains alive.
    pub terminal_agents: Arc<TerminalAgentService>,
    pub agent_sessions: Arc<AgentSessionService>,
    pub coding_harness_usage: Arc<CodingHarnessUsageService>,
    /// User-visible long operations are process-owned state. The dispatch
    /// facade scopes reads and cancellation to their authenticated owner.
    pub operations: Arc<DaemonOperationRegistry>,
    /// One wake handle is shared by commands and the loop host. A command must
    /// wake the runtime the daemon actually runs, never an orphaned runtime.
    pub loop_runtime: Arc<LoopScheduleRuntime>,
    /// The one live native-session authority used by foreground dispatch and
    /// background loops. It holds no persisted bearer credential.
    pub session: Arc<SessionAuthority>,
    /// Secure native account authority retained when the Console disconnects.
    pub accounts: Arc<crate::accounts::AccountAuthority>,
    pub cloud: Arc<DaemonCloudGateway>,
    /// The one MCP hub agents' tools are routed through (`crate::mcp`).
    pub mcp: Arc<exec_mcp_hub::Hub>,
    /// The Exec app's tools, attached by its native connection.
    pub app_tools: Arc<crate::mcp::AppTools>,
    /// Ephemeral Canvas capability registry. The runtime owns it; `effect_ready` is the Canvas effect gate.
    pub canvas_grants: Arc<crate::mcp::CanvasGrants>,
    /// The swarm: delegation, messaging, stops, leases, and promotion, over one ledger.
    pub swarm: exec_domain::orchestration::service::OrchestrationService,
    pub memory: Arc<crate::memory::MemorySupervisor>,
    pub oss_memory_gate: Arc<crate::memory::OssMemoryGate>,
    pub remote_tools: Arc<crate::remote_tools::RemoteToolManager>,
    pub sandbox: Arc<crate::sandbox::SandboxManager>,
    pub runner: Option<Arc<crate::runner::RunnerLeaseManager>>,
    pub headless_runner: bool,
    pub(crate) backup_settings: Arc<crate::backup_settings::BackupSettings>,
    pub(crate) worktree_cleanup: Arc<crate::worktree_cleanup::WorktreeCleanup>,
    pub private_roots: PrivateRoots,
    pub visible_roots: VisibleRoots,
    /// The user's home root, used to scope openable configuration paths.
    pub home_root: std::path::PathBuf,
    pub events: Arc<DaemonEventSink>,
    pub subscribers: Arc<SubscriberRegistry>,
    pub clock: Arc<SystemClock>,
    pub runtime: tokio::runtime::Handle,
}

impl Services {
    pub fn now_ms(&self) -> i64 {
        use exec_domain::Clock;
        self.clock.now_millis()
    }
}
