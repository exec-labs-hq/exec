//! Boots the brain the daemon owns.
//!
//! The caller supplies both the private application-data root and the person's
//! home root. Keeping those roots explicit is important: a production daemon
//! must use exactly the same artifact and workspace locations as the desktop
//! shell it replaces, while tests can still use isolated temporary roots.

mod background;
mod scheduler_health;
pub(crate) mod shutdown_owner;
use background::start_background_loops;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::agent_sessions::{AgentSessionService, CodingHarnessUsageService};
use exec_domain::event_sink::EventSink;
use exec_domain::harness_host::runtime::{HarnessHostRuntime, HarnessRuntimeCapabilities};
use exec_domain::loops::schedule::runtime::LoopScheduleRuntime;
use exec_domain::orchestration::skills::publish_first_use;
use exec_domain::paths::{PrivateRoots, VisibleRoots};
use exec_domain::pty::PtyManager;
use exec_domain::store::Store;
use exec_domain::tasks::TaskService;
use exec_domain::terminal_agents::TerminalAgentService;
use exec_domain::{Clock, SystemClock};

use crate::capabilities::{
    DaemonCloudGateway, DaemonHarnessSecrets, DaemonRequestDiagnostics, SessionAuthority,
};
use crate::delegation::DelegationAuthority;
use crate::lock::DataRootLock;
use crate::operations::DaemonOperationRegistry;
use crate::services::Services;
use crate::subscribers::SubscriberRegistry;
use crate::transport::token::ChannelToken;
use crate::wire_sink::DaemonEventSink;

/// Everything a running daemon holds for its lifetime.
pub struct Daemon {
    pub services: Services,
    pub socket_path: PathBuf,
    pub token: ChannelToken,
    /// Runs the brain-owned background loops. Dropping it stops them, which the
    /// drain does before the SQLite checkpoint so no pass writes mid-checkpoint.
    pub background: Option<tokio::runtime::Runtime>,
    /// Starts agents for admitted Loop Runs. Dropping it asks its threads to stop,
    /// before the background runtime they call into goes away.
    pub loop_engine: Option<crate::loop_engine::LoopEngine>,
    pub(crate) shutdown_owner: shutdown_owner::ShutdownOwner,
    /// Held to keep the OS lock; released on drop during the drain.
    pub _lock: DataRootLock,
}

/// Immutable filesystem roots for one daemon lifetime.
///
/// The desktop supervisor obtains these from Tauri's path resolver before it
/// starts execd. They are not inferred inside the daemon, which keeps daemon
/// ownership independent of a GUI runtime and makes tests deterministic.
#[derive(Clone, Debug)]
pub struct DaemonBootConfig {
    pub data_root: PathBuf,
    pub home_root: PathBuf,
    pub isolated_qa: bool,
}

impl DaemonBootConfig {
    pub fn new(data_root: PathBuf, home_root: PathBuf) -> Self {
        Self {
            data_root,
            home_root,
            isolated_qa: false,
        }
    }

    /// Compatibility constructor for M6 tests. Production always calls
    /// `boot_with_config` with a real home root.
    pub fn temporary(data_root: &Path) -> Self {
        Self::new(data_root.to_path_buf(), data_root.join("home"))
    }
}

pub fn boot(data_root: &Path) -> Result<Daemon, Box<dyn std::error::Error>> {
    boot_with_config(&DaemonBootConfig::temporary(data_root))
}

/// Opens all daemon-owned state and begins daemon-owned background work.
pub fn boot_with_config(config: &DaemonBootConfig) -> Result<Daemon, Box<dyn std::error::Error>> {
    boot_configured(config, true)
}

/// Focused unit fixtures drive daemon work explicitly and own a temporary root.
/// Skip perpetual work and the Memory child so the root can be removed on drop.
#[cfg(test)]
pub(crate) fn boot_test_fixture(data_root: &Path) -> Result<Daemon, Box<dyn std::error::Error>> {
    boot_configured(&DaemonBootConfig::temporary(data_root), false)
}

fn boot_configured(
    config: &DaemonBootConfig,
    start_background_services: bool,
) -> Result<Daemon, Box<dyn std::error::Error>> {
    let data_root = &config.data_root;
    let home = &config.home_root;
    let lock = DataRootLock::acquire(data_root)?;
    let mut shutdown_owner = shutdown_owner::ShutdownOwner::begin(data_root)?;
    let token = ChannelToken::mint(data_root)?;
    let socket_path = data_root.join("execd.sock");
    let clock = Arc::new(SystemClock);
    let now = clock.now_millis();

    // Clear any prior attempt's record, then check the store preflight so a
    // failure the user can act on (no free space, or a database a newer Exec
    // wrote) is recorded for the shell before this process exits.
    let db_path = data_root.join("exec.db");
    crate::boot_status::clear(data_root);
    if let Err(error) = exec_domain::store::migrations::preflight(&db_path) {
        if let Some(status) = crate::boot_status::from_preflight(&error) {
            crate::boot_status::write(data_root, &status);
        }
        return Err(boxed(error.to_string()));
    }
    if exec_domain::store::migrations::requires_pre_v39_backup(&db_path)
        .map_err(|error| boxed(error.to_string()))?
    {
        let worktree_roots = exec_domain::store::migrations::legacy_worktree_paths(&db_path)
            .map_err(|error| boxed(error.to_string()))?;
        exec_domain::store::backup::create_pre_v39_backup(
            &db_path,
            &data_root.join("exec.db.pre-v39"),
            &data_root.join(".exec.pre-v39.tar"),
            &worktree_roots,
        )
        .map_err(boxed)?;
    }
    let store = Arc::new(Store::open(&db_path).map_err(boxed)?);
    if let Err(error) = store.recover_interrupted_archives() {
        eprintln!("[execd] interrupted archive recovery skipped: {error}");
    }
    if let Err(error) = store.reconcile_orchestration_on_startup(now) {
        eprintln!("[execd] startup orchestration reconciliation skipped: {error}");
    }

    let subscribers = SubscriberRegistry::new();
    let events = Arc::new(DaemonEventSink::new(subscribers.clone()));
    let ptys = PtyManager::new();
    let private = PrivateRoots::from_app_data(data_root);
    let session = SessionAuthority::new();
    #[cfg(not(test))]
    let accounts = crate::accounts::AccountAuthority::open(data_root, store.clone());
    #[cfg(test)]
    let accounts = crate::accounts::AccountAuthority::fixture(store.clone());
    let cloud = DaemonCloudGateway::new(session.clone());
    let delegations = DelegationAuthority::new(&socket_path, packaged_execctl_directory());

    // A one-shot boot task: settle task conversations the previous process left
    // orphaned before any surface reads them.
    let tasks = Arc::new(TaskService::new(private.work_scopes.clone()).map_err(boxed)?);
    if let Err(error) = tasks.reconcile_orphans(&store) {
        eprintln!("[execd] task orphan reconciliation skipped: {error}");
    }

    // Conversation artifacts have always lived under this private root. A
    // parallel `artifacts/` directory silently lost history on every restart.
    let artifact_root = private.conversations.clone();
    // Without this the Harness Host records nothing: execd's stderr is not kept,
    // so a vendor process that exits during startup would leave no evidence.
    let channel = diagnostic_channel();
    let canvas_grants = crate::mcp::CanvasGrants::new(accounts.clone(), clock.clone());
    let harness = Arc::new(HarnessHostRuntime::with_capabilities(
        store.clone(),
        artifact_root,
        Some(harness_diagnostics_directory(&config.data_root, channel)),
        channel.to_owned(),
        HarnessRuntimeCapabilities {
            events: events.clone() as Arc<dyn EventSink>,
            secrets: if config.isolated_qa {
                Arc::new(crate::capabilities::QaHarnessSecrets)
            } else {
                Arc::new(DaemonHarnessSecrets)
            },
            request_diagnostics: Arc::new(DaemonRequestDiagnostics),
            worker_capability_revoker: delegations.clone(),
            canvas_mcp: canvas_grants.clone(),
        },
    ));
    // The runtime owns the registry strongly; the registry holds the runtime weakly (no cycle).
    let _ = canvas_grants.bind_runtime(Arc::downgrade(&harness));

    if let Err(error) = std::fs::create_dir_all(home) {
        eprintln!("[execd] skill publication home skipped: {error}");
    } else {
        publish_first_use(&store, home, now);
    }

    let terminal_agents = TerminalAgentService::new();
    let agent_sessions = AgentSessionService::new();
    let coding_harness_usage = CodingHarnessUsageService::new();
    let operations = DaemonOperationRegistry::new(events.clone());
    let loop_schedule_runtime = Arc::new(LoopScheduleRuntime::new());
    let visible = VisibleRoots::from_home(home);
    let background = build_background_runtime();
    let mcp = exec_mcp_hub::Hub::new();

    let memory = Arc::new(
        crate::memory::MemorySupervisor::new(&private.root).map_err(|e| boxed(e.message))?,
    );
    if start_background_services {
        if let Err(error) = background.block_on(memory.start()) {
            eprintln!("[execd] memory service startup deferred: {}", error.message);
        }
        let completion_hints = {
            let _runtime = background.enter();
            crate::memory::hints::MemoryCompletionHints::start(memory.manager().clone())
        };
        ptys.set_memory_completion_sink(completion_hints);
    }
    let judge_executor = crate::memory::judge_exec::JudgeExecutor::new(cloud.clone());
    let memory_provider = crate::memory::MemoryProvider::new(
        memory.manager().clone(),
        background.handle().clone(),
        Some(judge_executor.clone()),
    );
    mcp.registry().register(memory_provider).map_err(boxed)?;
    mcp.set_authority(crate::mcp::ComposedAuthority::new(
        crate::mcp::StoreAuthority::with_accounts(store.clone(), clock.clone(), accounts.clone()),
        canvas_grants.clone(),
    ));
    mcp.registry()
        .register(crate::mcp::LoopsProvider::new(
            store.clone(),
            clock.clone(),
            events.clone() as Arc<dyn EventSink>,
        ))
        .map_err(boxed)?;

    let services = Services {
        store: store.clone(),
        ptys,
        harness: harness.clone(),
        tasks,
        terminal_agents,
        agent_sessions,
        coding_harness_usage,
        operations,
        loop_runtime: loop_schedule_runtime.clone(),
        session: session.clone(),
        accounts: accounts.clone(),
        cloud: cloud.clone(),
        delegations,
        // [S9 provider] contracts 12.1: AppTools receives the existing account authority, never a rebuilt one.
        app_tools: crate::mcp::AppTools::new(mcp.clone(), accounts),
        canvas_grants,
        mcp,
        memory,
        private_roots: private.clone(),
        visible_roots: visible.clone(),
        home_root: home.clone(),
        events: events.clone(),
        subscribers,
        clock,
        runtime: background.handle().clone(),
    };

    // The brain-owned background loops run on a dedicated Tokio runtime that the
    // daemon holds for its lifetime. These are the loops the M6 work order says
    // execd must own; on the temporary root they tick and no-op while signed
    // out, exactly as the desktop does.
    let loop_engine = if start_background_services {
        let health = crate::lifecycle::HealthReporter::new(
            store.clone(),
            events.clone(),
            services.accounts.clone(),
        );
        let engine = crate::loop_engine::start(&services, health.clone(), shutdown_owner.previous)?;
        start_background_loops(
            &background,
            &services,
            judge_executor,
            &mut shutdown_owner,
            health,
        )?;
        Some(engine)
    } else {
        None
    };

    Ok(Daemon {
        services,
        socket_path,
        token,
        background: Some(background),
        loop_engine,
        shutdown_owner,
        _lock: lock,
    })
}

/// M10 packages `execctl` beside `execd`. Development and focused tests may
/// not have that sibling yet, which must not prevent a worker from starting.
fn packaged_execctl_directory() -> Option<String> {
    let executable = std::env::current_exe().ok()?;
    packaged_execctl_directory_from(&executable)
}

fn packaged_execctl_directory_from(executable: &Path) -> Option<String> {
    let directory = executable.parent()?.to_path_buf();
    is_executable_regular_file(&directory.join("execctl"))
        .then(|| directory.to_string_lossy().into_owned())
}

fn is_executable_regular_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return false;
    };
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

fn build_background_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .thread_name("execd-loops")
        .build()
        .expect("build background runtime")
}

/// Development and packaged evidence stay apart, matching the desktop recorder.
fn diagnostic_channel() -> &'static str {
    if cfg!(debug_assertions) {
        "development"
    } else {
        "packaged"
    }
}

/// Bounded runtime event segments live beside the desktop's own diagnostics.
fn harness_diagnostics_directory(data_root: &Path, channel: &str) -> PathBuf {
    data_root.join("diagnostics").join(channel).join("events")
}

fn boxed(message: String) -> Box<dyn std::error::Error> {
    Box::<dyn std::error::Error>::from(message)
}

#[cfg(test)]
mod tests {
    use super::{harness_diagnostics_directory, packaged_execctl_directory_from};

    #[test]
    fn harness_diagnostics_are_kept_under_the_data_root() {
        let root = std::path::Path::new("/data/com.exec.app");
        assert_eq!(
            harness_diagnostics_directory(root, "development"),
            root.join("diagnostics/development/events")
        );
    }

    #[test]
    fn packaged_execctl_must_be_an_executable_sibling_of_execd() {
        let root = std::env::temp_dir().join(format!(
            "execd-execctl-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let directory = root.join("Exec.app/Contents/MacOS");
        let executable = directory.join("execd");
        let execctl = directory.join("execctl");
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::File::create(&execctl).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;

            std::fs::set_permissions(&execctl, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        assert_eq!(
            packaged_execctl_directory_from(&executable),
            Some(directory.to_string_lossy().into_owned())
        );
        std::fs::remove_file(&execctl).unwrap();
        std::fs::create_dir(&execctl).unwrap();
        assert_eq!(packaged_execctl_directory_from(&executable), None);
        std::fs::remove_dir_all(root).unwrap();
    }
}
