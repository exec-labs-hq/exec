//! Background passes owned by the daemon rather than a Console connection.
use crate::capabilities::DaemonNotificationDelivery;
use crate::services::Services;
use exec_domain::event_sink::EventSink;
use exec_domain::loops::schedule::runner::{self, LoopScheduleHost};
use std::sync::Arc;

pub(super) fn start_background_loops(
    runtime: &tokio::runtime::Runtime,
    services: &Services,
    judge_executor: Arc<crate::memory::judge_exec::JudgeExecutor>,
    owner: &mut super::shutdown_owner::ShutdownOwner,
    health: Arc<crate::lifecycle::HealthReporter>,
) -> std::io::Result<()> {
    let host = Arc::new(LoopScheduleHost {
        runtime: services.loop_runtime.clone(),
        store: services.store.clone(),
        events: services.events.clone() as Arc<dyn EventSink>,
        notifications: Arc::new(DaemonNotificationDelivery::new(
            &services.home_root,
            services.accounts.clone(),
        )),
        current_user: services.accounts.clone(),
    });

    let guard = runtime.enter();
    let accounts = services.accounts.clone();
    runtime.spawn(async move {
        use exec_domain::auth_session::AuthSessionPort;
        loop {
            let authority = accounts.clone();
            let _ = tokio::task::spawn_blocking(move || authority.current_account()).await;
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
    owner.scheduler = Some(runner::start_controlled_observed(
        host,
        Some(Arc::new(super::scheduler_health::SchedulerHealth(health))),
    ));
    runtime.spawn(exec_domain::store::backup::run_scheduled_backup(
        services.store.clone(),
        services.private_roots.backups.clone(),
        services.harness.clone(),
        services.backup_settings.subscribe(),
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
    runtime.spawn(crate::memory::run_outbox_forwarder_gated(
        outbox_store,
        outbox_mgr,
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        services.oss_memory_gate.clone(),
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
    let curation_gate = services.oss_memory_gate.clone();
    // The sweep finishes before the driver can start a run, so it can never
    // remove the directory of a run that is in progress.
    runtime.spawn(async move {
        lesson_writer.remove_abandoned_runs().await;
        crate::memory::curation_driver::run_curation_driver_gated(
            curation_memory,
            judge_executor,
            lesson_writer,
            curation_gate,
        )
        .await
    });
    // Terminal report creation has a distinct owner from Run admission. A
    // settlement can happen through a deadline, an explicit stop, or failed
    // setup, and the report writer reconciles all of those paths uniformly.
    let report_services = services.clone();
    owner.workers.spawn("exec-run-report-writer", move |stop| {
        while !stop.is_stopped() {
            crate::dispatch::write_terminal_run_reports(
                &report_services.store,
                report_services.now_ms(),
            );
            if stop.wait(RUN_REPORT_WRITER_TICK) {
                break;
            }
        }
    })?;

    // Accepted stop operations recover even when no user action arrives after a
    // daemon restart, so a durable cancellation is never lost.
    let stop_services = services.clone();
    owner.workers.spawn("exec-stop-operations", move |stop| {
        let engine =
            crate::orchestration_engine::OrchestrationEngine::from_services(&stop_services);
        while !stop.wait(STOP_OPERATIONS_TICK) {
            crate::dispatch::orchestration::lifecycle::pump_stop_operations(&stop_services);
            let _ = engine.tick(stop_services.now_ms());
        }
    })?;
    let cleanup_services = services.clone();
    let cleanup_runtime = runtime.handle().clone();
    owner.workers.spawn("worktree-cleanup", move |stop| {
        cleanup_runtime.block_on(crate::worktree_cleanup::run(cleanup_services, stop));
    })?;
    drop(guard);
    Ok(())
}

/// How often accepted stop operations and background swarm ticks run.
const STOP_OPERATIONS_TICK: std::time::Duration = std::time::Duration::from_secs(1);
const RUN_REPORT_WRITER_TICK: std::time::Duration = std::time::Duration::from_secs(1);
