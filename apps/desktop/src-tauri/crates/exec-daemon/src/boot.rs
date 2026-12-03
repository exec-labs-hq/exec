//! Boots the brain the daemon owns.
mod background;
mod config;
mod helpers;
pub use config::DaemonBootConfig;
mod scheduler_health;
pub(crate) mod shutdown_owner;
use crate::capabilities::{DaemonCloudGateway, SessionAuthority};
use crate::lock::DataRootLock;
use crate::operations::DaemonOperationRegistry;
use crate::runner::RunnerWorkloads;
use crate::sandbox::SandboxEvents;
use crate::services::Services;
use crate::subscribers::SubscriberRegistry;
use crate::transport::token::ChannelToken;
use crate::wire_sink::DaemonEventSink;
use background::start_background_loops;
use exec_domain::agent_sessions::{AgentSessionService, CodingHarnessUsageService};
use exec_domain::event_sink::EventSink;
use exec_domain::loops::schedule::runtime::LoopScheduleRuntime;
use exec_domain::paths::{PrivateRoots, VisibleRoots};
use exec_domain::pty::PtyManager;
use exec_domain::tasks::TaskService;
use exec_domain::terminal_agents::TerminalAgentService;
use exec_domain::{Clock, SystemClock};
use helpers::{
    boxed, build_background_runtime, build_harness_runtime, open_preflighted_store,
    publish_home_skills, remove_stray_worktrees,
};
use std::path::{Path, PathBuf};
use std::sync::Arc;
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
    // Declared before `shutdown_owner` so late-boot errors drop `oss_backend`
    // while the Tokio runtime is still alive to run its clean shutdown.
    let background = build_background_runtime();
    let mut shutdown_owner = shutdown_owner::ShutdownOwner::begin(data_root)?;
    let token = ChannelToken::mint(data_root)?;
    let socket_path = data_root.join("execd.sock");
    let clock = Arc::new(SystemClock);
    let now = clock.now_millis();

    let store = open_preflighted_store(data_root, now)?;

    let subscribers = SubscriberRegistry::new();
    let events = Arc::new(DaemonEventSink::new(subscribers.clone()));
    let ptys = PtyManager::with_home_root(home.clone());
    let private = PrivateRoots::from_app_data(data_root);
    let session = SessionAuthority::new();
    #[cfg(not(test))]
    let accounts = crate::accounts::AccountAuthority::open(data_root, store.clone());
    #[cfg(test)]
    let accounts = crate::accounts::AccountAuthority::fixture(store.clone());
    let cloud = DaemonCloudGateway::new_for_data_root(
        session.clone(),
        accounts.clone(),
        data_root,
        crate::runner::enrollment_api_url(data_root).as_deref(),
    );
    let tasks = Arc::new(TaskService::new(private.work_scopes.clone()).map_err(boxed)?);
    if tasks.reconcile_orphans(&store).is_err() {
        tracing::warn!(target: "execd", "task orphan reconciliation skipped");
    }
    let canvas_grants = crate::mcp::CanvasGrants::new(accounts.clone(), clock.clone());
    let (secrets, harness) = build_harness_runtime(
        config,
        store.clone(),
        private.conversations.clone(),
        events.clone() as Arc<dyn EventSink>,
        canvas_grants.clone(),
    );
    publish_home_skills(&store, home, now);

    let terminal_agents = TerminalAgentService::new();
    let agent_sessions = AgentSessionService::new();
    let coding_harness_usage = CodingHarnessUsageService::new();
    let operations = DaemonOperationRegistry::new(events.clone());
    let loop_schedule_runtime = Arc::new(LoopScheduleRuntime::new());
    let visible = VisibleRoots::from_home(home);
    let mcp = exec_mcp_hub::Hub::new();
    let oss_memory_gate = crate::memory::OssMemoryGate::from_data_root(data_root);
    if !oss_memory_gate.is_enabled() {
        // OSS mode with no provider key at launch: nothing will drain the outbox, so do not fill it.
        if let Err(error) = store.set_memory_outbox_capture(false) {
            tracing::warn!(target: "memory", code = %error, "could not pause memory outbox capture");
        }
    }
    let memory = Arc::new(
        crate::memory::MemorySupervisor::with_home(&private.root, home)
            .map_err(|e| boxed(e.message))?,
    );
    let sandbox = crate::sandbox::SandboxManager::new(
        data_root,
        &private.root,
        store.clone(),
        secrets,
        Some(SandboxEvents::new(session.clone(), subscribers.clone())),
        background.handle().clone(),
    );
    let headless_runner = crate::runner::is_headless_runner(data_root, config.headless_runner);
    if start_background_services {
        drop(
            background
                .handle()
                .spawn_blocking(crate::sandbox::podman::sweep_stale_containers),
        );
        harness.spawn_idle_retirement(background.handle());
        memory.set_managed_lifecycle(true);
        if oss_memory_gate.is_enabled() {
            if let Err(error) = background.block_on(memory.start()) {
                tracing::warn!(target: "execd", code = %error.code, "memory service startup deferred");
            }
        }
        let _runtime = background.enter();
        let hints = crate::memory::hints::MemoryCompletionHints::start_gated(
            memory.manager().clone(),
            oss_memory_gate.clone(),
        );
        ptys.set_memory_completion_sink(hints);
    }
    let judge_executor = crate::memory::judge_exec::JudgeExecutor::paced_in_mode(
        cloud.clone(),
        oss_memory_gate.is_oss_mode(),
    );
    let memory_provider = crate::memory::MemoryProvider::new_gated(
        memory.manager().clone(),
        background.handle().clone(),
        Some(judge_executor.clone()),
        oss_memory_gate.clone(),
    );
    memory_provider.bind_authority(&mcp);
    mcp.registry().register(memory_provider).map_err(boxed)?;
    mcp.set_authority(crate::mcp::ComposedAuthority::with_external(
        crate::mcp::StoreAuthority::with_native_accounts(
            store.clone(),
            clock.clone(),
            accounts.clone(),
            session.clone(),
        ),
        canvas_grants.clone(),
        store.clone(),
        clock.clone(),
        accounts.clone(),
        session.clone(),
        ptys.tool_grants(),
    ));
    let swarm = crate::mcp::register_orchestration(
        mcp.registry(),
        store.clone(),
        cloud.clone() as Arc<dyn exec_domain::cloud_api::CloudGateway>,
        terminal_agents.clone(),
        background.handle().clone(),
        clock.clone(),
    )
    .map_err(boxed)?;
    crate::mcp::register_builtin(
        mcp.registry(),
        store.clone(),
        clock.clone(),
        events.clone() as Arc<dyn EventSink>,
        swarm.service.clone(),
    )
    .map_err(boxed)?;
    let remote_tools = crate::remote_tools::RemoteToolManager::new(
        data_root,
        store.clone(),
        clock.clone(),
        events.clone() as Arc<dyn EventSink>,
        background.handle().clone(),
    );
    remote_tools
        .register_providers(mcp.registry())
        .map_err(boxed)?;
    let runner = crate::runner::attach_on_boot(
        headless_runner,
        data_root,
        start_background_services,
        session.clone(),
        accounts.clone(),
        RunnerWorkloads {
            harness: harness.clone(),
            ptys: ptys.clone(),
            sandbox: sandbox.clone(),
            computer: remote_tools.computer.clone(),
            runtime: background.handle().clone(),
        },
    );
    let services = Services {
        store: store.clone(),
        ptys,
        mcp_command: exec_domain::mcp_registration::stub_from_environment(),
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
        app_tools: crate::mcp::AppTools::new(mcp.clone(), accounts),
        canvas_grants,
        swarm: swarm.service.clone(),
        mcp,
        memory,
        oss_memory_gate,
        remote_tools,
        sandbox,
        runner,
        headless_runner,
        backup_settings: Arc::new(crate::backup_settings::BackupSettings::open(data_root)),
        worktree_cleanup: crate::worktree_cleanup::WorktreeCleanup::new(data_root),
        private_roots: private.clone(),
        visible_roots: visible.clone(),
        home_root: home.clone(),
        events: events.clone(),
        subscribers,
        clock,
        runtime: background.handle().clone(),
    };
    swarm.bind(services.clone());
    remove_stray_worktrees(&services);
    crate::runner::repair_headless_skills(&services);

    shutdown_owner.oss_backend = crate::oss_backend::maybe_start(
        data_root,
        &services,
        start_background_services,
        &background,
    )?;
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
