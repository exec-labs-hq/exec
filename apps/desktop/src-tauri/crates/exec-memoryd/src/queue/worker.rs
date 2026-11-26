//! Background queue worker executing synchronization and ingestion jobs.

use std::path::PathBuf;
use std::sync::Arc;
use tokio::time::Duration;

use crate::db::DbHandle;
use crate::queue::idle;
use crate::queue::lease::QueueLane;
use crate::queue::reconcile::run_reconcile_source;
use crate::queue::store::*;
use crate::shutdown::ShutdownSignal;

pub async fn run_queue_worker(db: Arc<DbHandle>, home_dir: PathBuf, mut shutdown: ShutdownSignal) {
    let worker_id = format!("worker_{}", std::process::id());

    // A write that commits while the worker is busy leaves one permit, so the next idle check runs.
    let wake = db.queue_wake().clone();
    loop {
        // 1. Read-only plan: lease or reclaim only when there is something to do right now.
        //    A failed read falls back to the previous always-try path with a bounded retry delay.
        let now = chrono::Utc::now().timestamp();
        let plan = db.with_read(move |conn| idle::plan(conn, now)).await;
        if let Ok(plan) = &plan {
            if !plan.has_work_now() {
                let delay = plan.sleep_for(now);
                if idle::wait(&wake, &mut shutdown, delay).await == idle::Woken::Shutdown {
                    break;
                }
                continue;
            }
        }
        if plan.as_ref().map_or(true, |plan| plan.reclaim_due) {
            let _ = db.with_write_quiet(reclaim_expired_leases).await;
        }

        // 2. Try to lease next eligible job
        let wid = worker_id.clone();
        let leased_job = match db
            .with_write_quiet(move |conn| lease_next_job(conn, &wid, 60, QueueLane::Sync))
            .await
        {
            Ok(j) => j,
            Err(_e) => {
                tracing::warn!(target: "exec-memoryd", "queue lease failed");
                None
            }
        };

        if let Some(job) = leased_job {
            let jid = job.id.clone();
            let _ = db
                .with_write_quiet(move |conn| mark_running(conn, &jid))
                .await;

            match job.work_kind.as_str() {
                "reconcile_source" => {
                    if let Some(ref sid) = job.source_id {
                        let cancelled = db.cancellation().register(&job.id, Some(sid));
                        let cancelled_tok = cancelled.clone();
                        let jid_reg = job.id.clone();
                        let (progress_tx, mut progress_rx) =
                            tokio::sync::watch::channel(None::<(usize, Option<usize>)>);
                        let db_prog = db.clone();
                        let jid_prog = job.id.clone();
                        let progress_task = tokio::spawn(async move {
                            let mut last_written =
                                tokio::time::Instant::now() - Duration::from_millis(200);
                            while progress_rx.changed().await.is_ok() {
                                let val = *progress_rx.borrow_and_update();
                                if let Some((comp, tot)) = val {
                                    let elapsed = last_written.elapsed();
                                    let is_final = tot.map(|t| comp >= t).unwrap_or(false);
                                    if !is_final && elapsed < Duration::from_millis(100) {
                                        tokio::time::sleep(Duration::from_millis(100) - elapsed)
                                            .await;
                                    }
                                    let latest = *progress_rx.borrow_and_update();
                                    if let Some((c, t)) = latest {
                                        let j = jid_prog.clone();
                                        let _ = db_prog
                                            .with_write_quiet(move |conn| {
                                                update_progress(conn, &j, c, t)
                                            })
                                            .await;
                                        last_written = tokio::time::Instant::now();
                                    }
                                }
                            }
                        });

                        let on_prog = move |comp: usize, tot: Option<usize>| {
                            let _ = progress_tx.send(Some((comp, tot)));
                        };

                        let reconcile_result =
                            run_reconcile_source(db.clone(), sid, &home_dir, cancelled, on_prog)
                                .await;
                        let _ = progress_task.await;

                        match reconcile_result {
                            Ok(_) => {
                                db.cancellation().unregister(&jid_reg);
                                if !cancelled_tok.load(std::sync::atomic::Ordering::SeqCst) {
                                    let jid = job.id.clone();
                                    let _ = db
                                        .with_write_quiet(move |conn| complete_job(conn, &jid))
                                        .await;
                                }
                            }
                            Err(e) => {
                                db.cancellation().unregister(&jid_reg);
                                if !cancelled_tok.load(std::sync::atomic::Ordering::SeqCst) {
                                    let jid = job.id.clone();
                                    let err_msg = e.to_string();
                                    let _ = db
                                        .with_write_quiet(move |conn| {
                                            fail_or_retry_job(conn, &jid, &err_msg)
                                        })
                                        .await;
                                }
                            }
                        }
                    } else {
                        let jid = job.id.clone();
                        let _ = db
                            .with_write_quiet(move |conn| complete_job(conn, &jid))
                            .await;
                    }
                }
                "reindex" => match crate::operations::run_full_reindex(&db).await {
                    Ok(_) => {
                        let jid = job.id.clone();
                        let _ = db
                            .with_write_quiet(move |conn| complete_job(conn, &jid))
                            .await;
                    }
                    Err(e) => {
                        let jid = job.id.clone();
                        let err_msg = e.to_string();
                        let _ = db
                            .with_write_quiet(move |conn| fail_or_retry_job(conn, &jid, &err_msg))
                            .await;
                    }
                },
                _ => {
                    let jid = job.id.clone();
                    let _ = db
                        .with_write_quiet(move |conn| complete_job(conn, &jid))
                        .await;
                }
            }
            // Yield briefly to let other tasks proceed
            tokio::task::yield_now().await;
        } else {
            // Nothing was leased although the plan (or its failed read) said to try: back off a
            // bounded moment instead of spinning on a lease error or unrelated commit signal.
            let delay = if plan.is_err() {
                idle::READ_RETRY
            } else {
                idle::LEASE_RETRY
            };
            tokio::select! {
                _ = shutdown.recv() => break,
                _ = tokio::time::sleep(delay) => {}
            }
        }
    }
}
