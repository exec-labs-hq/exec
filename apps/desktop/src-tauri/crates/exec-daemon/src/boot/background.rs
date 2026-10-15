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
    owner.workers.spawn("exec-queue-drain", move |stop| {
        while !stop.is_stopped() {
            let had_work = if let Ok(due) = queue_services.store.queue_due(1) {
                if !due.is_empty() {
                    use exec_domain::auth_session::AuthSessionPort;
                    let principal = queue_services
                        .accounts
                        .current_account()
                        .ok()
                        .flatten()
                        .map(|account| exec_domain::VerifiedPrincipal {
                            user_id: account.user_id,
                            organization_id: None,
                            organization_role: None,
                        });
                    if let Some(principal) = principal {
                        let context = crate::dispatch::RequestContext {
                            principal,
                            subscriber_id: "daemon-queue-worker".to_string(),
                            delegated_actor: None,
                            control: None,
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
            if stop.wait(std::time::Duration::from_millis(delay_ms)) {
                break;
            }
        }
    })?;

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

    // The orchestrator wake scheduler.
    //
    // Separate from the queue drain on purpose. The drain is a hot loop that
    // must react within milliseconds of a slot freeing; this ticks on a human
    // timescale and its own work is rate-limited by a debounce and a budget.
    // Sharing one thread would either make the drain sluggish or make this
    // needlessly hot.
    crate::dispatch::orchestration::file_channel::sweep_orphaned_run_directories(services);
    let wake_services = services.clone();
    owner.workers.spawn("exec-wake-scheduler", move |stop| {
        while !stop.wait(WAKE_SCHEDULER_TICK) {
            // File requests become durable mailbox state before wake policy
            // observes it, so a child report and its parent wake stay ordered.
            crate::dispatch::orchestration::file_channel::sweep(&wake_services);
            crate::dispatch::orchestration::wake::pump_wakes(&wake_services);
        }
    })?;
    drop(guard);
    Ok(())
}

/// How often the wake scheduler evaluates active runs.
///
/// Well below the debounce window, so a burst of worker activity is noticed
/// promptly, and far above anything that would make an idle machine busy: a
/// pass over zero active runs is a single indexed query.
const WAKE_SCHEDULER_TICK: std::time::Duration = std::time::Duration::from_secs(5);
const RUN_REPORT_WRITER_TICK: std::time::Duration = std::time::Duration::from_secs(1);
