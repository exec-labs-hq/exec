//! Background queue worker executing synchronization and ingestion jobs.

use std::path::PathBuf;
use std::sync::Arc;
use tokio::time::{sleep, Duration};

use crate::db::DbHandle;
use crate::queue::lease::QueueLane;
use crate::queue::reconcile::run_reconcile_source;
use crate::queue::store::*;
use crate::shutdown::ShutdownSignal;

pub async fn run_queue_worker(db: Arc<DbHandle>, home_dir: PathBuf, mut shutdown: ShutdownSignal) {
    let worker_id = format!("worker_{}", std::process::id());

    loop {
        // 1. Periodically reclaim expired leases
        let _ = db.with_write(reclaim_expired_leases).await;

        // 2. Try to lease next eligible job
        let wid = worker_id.clone();
        let leased_job = match db
            .with_write(move |conn| lease_next_job(conn, &wid, 60, QueueLane::Sync))
            .await
        {
            Ok(j) => j,
            Err(e) => {
                eprintln!("[exec-memoryd] Queue lease error: {e}");
                None
            }
        };

        if let Some(job) = leased_job {
            let jid = job.id.clone();
            let _ = db.with_write(move |conn| mark_running(conn, &jid)).await;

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
                                            .with_write(move |conn| update_progress(conn, &j, c, t))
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
                                    let _ =
                                        db.with_write(move |conn| complete_job(conn, &jid)).await;
                                }
                            }
                            Err(e) => {
                                db.cancellation().unregister(&jid_reg);
                                if !cancelled_tok.load(std::sync::atomic::Ordering::SeqCst) {
                                    let jid = job.id.clone();
                                    let err_msg = e.to_string();
                                    let _ = db
                                        .with_write(move |conn| {
                                            fail_or_retry_job(conn, &jid, &err_msg)
                                        })
                                        .await;
                                }
                            }
                        }
                    } else {
                        let jid = job.id.clone();
                        let _ = db.with_write(move |conn| complete_job(conn, &jid)).await;
                    }
                }
                "reindex" => match crate::operations::run_full_reindex(&db).await {
                    Ok(_) => {
                        let jid = job.id.clone();
                        let _ = db.with_write(move |conn| complete_job(conn, &jid)).await;
                    }
                    Err(e) => {
                        let jid = job.id.clone();
                        let err_msg = e.to_string();
                        let _ = db
                            .with_write(move |conn| fail_or_retry_job(conn, &jid, &err_msg))
                            .await;
                    }
                },
                _ => {
                    let jid = job.id.clone();
                    let _ = db.with_write(move |conn| complete_job(conn, &jid)).await;
                }
            }
            // Yield briefly to let other tasks proceed
            tokio::task::yield_now().await;
        } else {
            tokio::select! {
                _ = shutdown.recv() => {
                    break;
                }
                _ = sleep(Duration::from_millis(500)) => {}
            }
        }
    }
}
