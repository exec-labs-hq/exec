//! Boots the brain the daemon owns.
//!
//! The caller supplies both the private application-data root and the person's
//! home root. Keeping those roots explicit is important: a production daemon
//! must use exactly the same artifact and workspace locations as the desktop
//! shell it replaces, while tests can still use isolated temporary roots.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::agent_sessions::{AgentSessionService, CodingHarnessUsageService};
use exec_domain::event_sink::EventSink;
use exec_domain::goal::schedule::runner::{self, GoalScheduleHost};
use exec_domain::goal::schedule::runtime::GoalScheduleRuntime;
use exec_domain::harness_host::runtime::{HarnessHostRuntime, HarnessRuntimeCapabilities};
use exec_domain::orchestration::skills::publish_first_use;
use exec_domain::paths::{PrivateRoots, VisibleRoots};
use exec_domain::pty::PtyManager;
use exec_domain::review::{ReviewCapabilities, ReviewCoordinator};
use exec_domain::store::Store;
use exec_domain::tasks::TaskService;
use exec_domain::terminal_agents::TerminalAgentService;
use exec_domain::{Clock, SystemClock};

use crate::capabilities::{
    DaemonCloudGateway, DaemonHarnessSecrets, DaemonNotificationDelivery, DaemonRequestDiagnostics,
    SessionAuthority,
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
    let data_root = &config.data_root;
    let home = &config.home_root;
    let lock = DataRootLock::acquire(data_root)?;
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
    let cloud = DaemonCloudGateway::new(session.clone());
    let delegations = DelegationAuthority::new(&socket_path, packaged_execctl_directory());

    let initial_user_and_thread: Option<(String, String, String)> = (|| {
        let user_id: String = store
            .lock_connection()
            .ok()?
            .query_row("SELECT id FROM users LIMIT 1", [], |r| r.get(0))
            .ok()?;
        let workspace = store.load_workspace(&user_id).ok()?;
        let thread = workspace.threads.into_iter().next()?;
        let conversation_id: String = store
            .lock_connection()
            .ok()?
            .query_row(
                "SELECT id FROM conversations WHERE thread_id=?1 ORDER BY updated_at DESC LIMIT 1",
                [&thread.id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| thread.id.clone());
        Some((user_id, thread.id, conversation_id))
    })();

    if let Some((user_id, thread_id, conversation_id)) = initial_user_and_thread {
        let principal = exec_domain::VerifiedPrincipal {
            user_id,
            organization_id: None,
            organization_role: None,
        };
        let _ = delegations.issue_root(principal, thread_id, conversation_id);
    }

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
        },
    ));

    if let Err(error) = std::fs::create_dir_all(home) {
        eprintln!("[execd] skill publication home skipped: {error}");
    } else {
        publish_first_use(&store, home, now);
    }

    // The review lifecycle coordinator. Its reconciliation is per-user, so on
    // the signed-out M6 root it does nothing until a session owns it (M7); this
    // completes the brain-owned registration the work order requires.
    let review = Arc::new(ReviewCoordinator::new(
        store.clone(),
        harness.clone(),
        ReviewCapabilities {
            events: events.clone() as Arc<dyn EventSink>,
            private_roots: private.clone(),
        },
    ));

    let terminal_agents = TerminalAgentService::new();
    let agent_sessions = AgentSessionService::new();
    let coding_harness_usage = CodingHarnessUsageService::new();
    let operations = DaemonOperationRegistry::new(events.clone());
    let goal_schedule_runtime = Arc::new(GoalScheduleRuntime::new());
    let visible = VisibleRoots::from_home(home);
    let background = build_background_runtime();
    let mcp = exec_mcp_hub::Hub::new();

    let memory = Arc::new(
        crate::memory::MemorySupervisor::new(&private.root).map_err(|e| boxed(e.message))?,
    );
    if let Err(error) = background.block_on(memory.start()) {
        eprintln!("[execd] memory service startup deferred: {}", error.message);
    }
    let completion_hints = {
        let _runtime = background.enter();
        crate::memory::hints::MemoryCompletionHints::start(memory.manager().clone())
    };
    ptys.set_memory_completion_sink(completion_hints);
    let judge_executor = crate::memory::judge_exec::JudgeExecutor::new(cloud.clone());
    let memory_provider = crate::memory::MemoryProvider::new(
        memory.manager().clone(),
        background.handle().clone(),
        Some(judge_executor.clone()),
    );
    mcp.registry().register(memory_provider).map_err(boxed)?;

    let services = Services {
        store: store.clone(),
        ptys,
        harness: harness.clone(),
        tasks,
        review,
        terminal_agents,
        agent_sessions,
        coding_harness_usage,
        operations,
        loop_runtime: goal_schedule_runtime.clone(),
        session: session.clone(),
        cloud: cloud.clone(),
        delegations,
        app_tools: crate::mcp::AppTools::new(mcp.clone()),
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
    start_background_loops(&background, &services, judge_executor);

    Ok(Daemon {
        services,
        socket_path,
        token,
        background: Some(background),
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

fn start_background_loops(
    runtime: &tokio::runtime::Runtime,
    services: &Services,
    judge_executor: Arc<crate::memory::judge_exec::JudgeExecutor>,
) {
    let host = Arc::new(GoalScheduleHost {
        runtime: services.loop_runtime.clone(),
        store: services.store.clone(),
        events: services.events.clone() as Arc<dyn EventSink>,
        notifications: Arc::new(DaemonNotificationDelivery),
        cloud: services.cloud.clone(),
        current_user: services.session.clone(),
        projection_scope: services.session.clone(),
    });

    let guard = runtime.enter();
    runner::start(host);
    runtime.spawn(exec_domain::store::backup::run_scheduled_backup(
        services.store.clone(),
        services.private_roots.backups.clone(),
        services.harness.clone(),
    ));
    runtime.spawn(exec_domain::store::lifecycle::run_retention(
        services.store.clone(),
        services.private_roots.conversations.clone(),
    ));
    runtime.spawn(exec_domain::storage::reconciler::run(
        services.store.clone(),
        services.visible_roots.clone(),
        services.private_roots.clone(),
    ));
    let outbox_store = services.store.clone();
    let outbox_mgr = services.memory.manager().clone();
    runtime.spawn(crate::memory::run_outbox_forwarder(
        outbox_store,
        outbox_mgr,
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
    ));
    let lesson_writer = Arc::new(
        crate::memory::writer_exec::WriterExecutor::new(
            services.harness.clone(),
            services.session.clone(),
            &services.private_roots.root,
        )
        .with_terminal_agents(crate::memory::writer_exec::TerminalWriter::new(
            services.terminal_agents.clone(),
            services.store.clone(),
        )),
    );
    let curation_memory = services.memory.manager().clone();
    // The sweep finishes before the driver can start a run, so it can never
    // remove the directory of a run that is in progress.
    runtime.spawn(async move {
        lesson_writer.remove_abandoned_runs().await;
        crate::memory::curation_driver::run_curation_driver(
            curation_memory,
            judge_executor,
            lesson_writer,
        )
        .await
    });
    let queue_services = services.clone();
    std::thread::Builder::new()
        .name("exec-queue-drain".to_string())
        .spawn(move || loop {
            let had_work = if let Ok(due) = queue_services.store.queue_due(1) {
                if !due.is_empty() {
                    let principal = queue_services.session.principal().or_else(|| {
                        let first = due.first()?;
                        Some(exec_domain::VerifiedPrincipal {
                            user_id: first.user_id.clone(),
                            organization_id: None,
                            organization_role: None,
                        })
                    });
                    if let Some(principal) = principal {
                        let context = crate::dispatch::RequestContext {
                            principal,
                            subscriber_id: "daemon-queue-worker".to_string(),
                            delegated_actor: None,
                        };
                        crate::dispatch::orchestration::delegation::pump_queue(
                            &queue_services,
                            &context,
                        );
                    }
                    true
                } else {
                    false
                }
            } else {
                false
            };

            let delay_ms = if had_work { 25 } else { 100 };
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        })
        .expect("queue drain thread");

    // Goal Run setup is daemon-owned durable work. It intentionally operates
    // from the Run's persisted owner rather than a selected organization, so a
    // scheduled Goal remains startable offline and without a workspace.
    let goal_run_services = services.clone();
    std::thread::Builder::new()
        .name("exec-goal-run-engine".to_string())
        .spawn(move || loop {
            crate::dispatch::pump_scheduled_run_jobs(&goal_run_services);
            std::thread::sleep(GOAL_RUN_ENGINE_TICK);
        })
        .expect("goal Run engine thread");

    // Terminal report creation has a distinct owner from Run admission. A
    // settlement can happen through a deadline, an explicit stop, or failed
    // setup, and the report writer reconciles all of those paths uniformly.
    let report_services = services.clone();
    std::thread::Builder::new()
        .name("exec-goal-report-writer".to_string())
        .spawn(move || loop {
            crate::dispatch::write_terminal_run_reports(
                &report_services.store,
                report_services.now_ms(),
            );
            std::thread::sleep(GOAL_REPORT_WRITER_TICK);
        })
        .expect("goal report writer thread");

    // The orchestrator wake scheduler.
    //
    // Separate from the queue drain on purpose. The drain is a hot loop that
    // must react within milliseconds of a slot freeing; this ticks on a human
    // timescale and its own work is rate-limited by a debounce and a budget.
    // Sharing one thread would either make the drain sluggish or make this
    // needlessly hot.
    crate::dispatch::orchestration::file_channel::sweep_orphaned_run_directories(services);
    let wake_services = services.clone();
    std::thread::Builder::new()
        .name("exec-wake-scheduler".to_string())
        .spawn(move || loop {
            std::thread::sleep(WAKE_SCHEDULER_TICK);
            // File requests become durable mailbox state before wake policy
            // observes it, so a child report and its parent wake stay ordered.
            crate::dispatch::orchestration::file_channel::sweep(&wake_services);
            crate::dispatch::orchestration::wake::pump_wakes(&wake_services);
        })
        .expect("wake scheduler thread");
    drop(guard);
}

/// How often the wake scheduler evaluates active runs.
///
/// Well below the debounce window, so a burst of worker activity is noticed
/// promptly, and far above anything that would make an idle machine busy: a
/// pass over zero active runs is a single indexed query.
const WAKE_SCHEDULER_TICK: std::time::Duration = std::time::Duration::from_secs(5);
const GOAL_RUN_ENGINE_TICK: std::time::Duration = std::time::Duration::from_secs(1);
const GOAL_REPORT_WRITER_TICK: std::time::Duration = std::time::Duration::from_secs(1);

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
