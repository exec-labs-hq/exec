//! Reliability fault matrix for the export job (`10-performance-tests-acceptance.md` section 3).
//! Every row injects one fault through the real runner with the fake helper and asserts the same
//! zero-leftover contract: no `.part` file anywhere, nothing in Downloads, no job directory, no live helper
//! process, the single heavy slot is free again and the keep-awake hold is released.
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::cancel::pid_is_alive;
use super::precheck::MIN_AVAILABLE_MEMORY_BYTES;
use super::reaper::reap_stale_job_dirs;
use super::run::{acquire_export_slot, run_export_job};
use super::run_test_fixture::{ConfigurableProbe, RunHarness};
use super::state::{write_state_file, JobErrorCode, JobState, PersistedJobState};
use crate::studio::video::video_tmp_root;

fn probe(mem: u64, disk: u64) -> Arc<ConfigurableProbe> {
    Arc::new(ConfigurableProbe {
        mem_bytes: mem,
        disk_bytes: disk,
        phase_hook: None,
    })
}
fn healthy() -> Arc<ConfigurableProbe> {
    probe(MIN_AVAILABLE_MEMORY_BYTES * 2, 20 * 1024 * 1024 * 1024)
}

fn parts_under(dir: &Path, found: &mut Vec<String>) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.contains(".part") {
            found.push(path.display().to_string());
        }
        if path.is_dir() {
            parts_under(&path, found);
        }
    }
}

/// The zero-leftover assertion every fault row shares.
fn assert_zero_leftovers(h: &RunHarness, job_id: &str, row: &str) {
    let mut parts = Vec::new();
    parts_under(&h.root, &mut parts);
    assert!(parts.is_empty(), "{row}: leftover .part files {parts:?}");
    assert_eq!(
        fs::read_dir(&h.downloads_dir).unwrap().count(),
        0,
        "{row}: Downloads must be empty"
    );
    assert!(
        !video_tmp_root(&h.app_data).join(job_id).exists(),
        "{row}: job dir must be removed"
    );
    assert!(
        !h.registry.has_active_heavy(),
        "{row}: the heavy slot must be free"
    );
    assert!(
        !h.awake.0.lock().unwrap().last().copied().unwrap_or(false),
        "{row}: keep-awake released"
    );
}

fn pids(marker: &Path) -> Vec<u32> {
    fs::read_to_string(marker)
        .map(|s| s.trim().split(',').filter_map(|p| p.parse().ok()).collect())
        .unwrap_or_default()
}

async fn run_scenario(
    h: &RunHarness,
    job: &str,
    scenario: &str,
    probe: Arc<ConfigurableProbe>,
) -> super::registry::JobSnapshot {
    let hash = "7".repeat(40);
    h.put_blob(&hash, "mp4");
    let mut req = h.base_request(job, &hash);
    req.spec["testScenario"] = serde_json::json!(scenario);
    req.spec["testMarker"] = serde_json::json!(h.root.join(format!("{job}.pid")).to_str().unwrap());
    let guard = acquire_export_slot(&h.registry, job).unwrap();
    run_export_job(guard, req, h.deps(probe)).await
}

#[tokio::test]
async fn disk_full_before_and_inside_the_helper_leaves_nothing() {
    let h = RunHarness::new("fm-disk");
    let early = run_scenario(
        &h,
        "fm-disk-pre",
        "happy",
        probe(MIN_AVAILABLE_MEMORY_BYTES * 2, 1024),
    )
    .await;
    assert_eq!(early.state, JobState::Failed(JobErrorCode::DiskFull));
    assert!(
        !h.root.join("fm-disk-pre.pid").exists(),
        "refused before the helper spawned"
    );
    assert_zero_leftovers(&h, "fm-disk-pre", "disk full precheck");
    let inside = run_scenario(&h, "fm-disk-in", "result_disk_full", healthy()).await;
    assert_eq!(inside.state, JobState::Failed(JobErrorCode::DiskFull));
    assert_zero_leftovers(&h, "fm-disk-in", "disk full inside helper");
}

#[tokio::test]
async fn helper_nonzero_exit_fails_with_plain_copy_and_cleans_up() {
    let h = RunHarness::new("fm-nonzero");
    let snap = run_scenario(&h, "fm-nonzero", "nonzero", healthy()).await;
    assert_eq!(snap.state, JobState::Failed(JobErrorCode::ExportFailed));
    assert_eq!(
        snap.error.unwrap().message,
        "The video could not be saved. Try again."
    );
    assert_zero_leftovers(&h, "fm-nonzero", "helper non-zero exit");
}

#[tokio::test]
async fn helper_hang_is_killed_at_the_deadline_and_sigterm_ignorer_dies_on_cancel() {
    let h = RunHarness::new("fm-hang");
    let hash = "7".repeat(40);
    h.put_blob(&hash, "mp4");
    let mut req = h.base_request("fm-hang", &hash);
    req.spec["testScenario"] = serde_json::json!("hang");
    req.spec["testMarker"] = serde_json::json!(h.root.join("fm-hang.pid").to_str().unwrap());
    let mut deps = h.deps(healthy());
    deps.config.deadline_override = Some(Duration::from_millis(150));
    let guard = acquire_export_slot(&h.registry, "fm-hang").unwrap();
    let snap = run_export_job(guard, req, deps).await;
    assert_eq!(snap.state, JobState::Failed(JobErrorCode::Timeout));
    assert!(
        pids(&h.root.join("fm-hang.pid"))
            .iter()
            .all(|p| !pid_is_alive(*p)),
        "no orphan helper after the deadline"
    );
    assert_zero_leftovers(&h, "fm-hang", "helper hang");

    let marker = h.root.join("fm-term.pid");
    let mut req = h.base_request("fm-term", &hash);
    req.spec["testScenario"] = serde_json::json!("ignore_sigterm");
    req.spec["testMarker"] = serde_json::json!(marker.to_str().unwrap());
    let registry = h.registry.clone();
    let waiting = marker.clone();
    let canceller = tokio::spawn(async move {
        for _ in 0..500 {
            if waiting.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let at = Instant::now();
        let _ = registry.cancel("fm-term");
        at
    });
    let guard = acquire_export_slot(&h.registry, "fm-term").unwrap();
    let snap = run_export_job(guard, req, h.deps(healthy())).await;
    let at = canceller.await.unwrap();
    assert_eq!(snap.state, JobState::Cancelled);
    assert!(
        at.elapsed() < Duration::from_secs(2),
        "cancel took {:?}",
        at.elapsed()
    );
    assert!(pids(&marker).iter().all(|p| !pid_is_alive(*p)));
    assert_zero_leftovers(&h, "fm-term", "helper ignores SIGTERM");
}

#[tokio::test]
async fn helper_sigkilled_mid_export_leaves_no_part_and_relaunch_reaper_clears_a_quit_app() {
    let h = RunHarness::new("fm-kill");
    let snap = run_scenario(&h, "fm-kill", "sigkill_self", healthy()).await;
    assert!(
        matches!(snap.state, JobState::Failed(_)),
        "{:?}",
        snap.state
    );
    assert_zero_leftovers(&h, "fm-kill", "helper SIGKILL");

    // App quit during export: the next launch reaps a stale job dir that holds a `.part`.
    let stale = video_tmp_root(&h.app_data).join("fm-quit");
    fs::create_dir_all(&stale).unwrap();
    fs::write(stale.join("teaser.mp4.part"), b"half").unwrap();
    let mut exited = std::process::Command::new("/usr/bin/true").spawn().unwrap();
    let dead_pid = exited.id();
    let _ = exited.wait();
    let mut state = PersistedJobState::new("fm-quit".into(), JobState::Encoding, Some(dead_pid));
    state.owner_pid = dead_pid;
    write_state_file(&stale, &state).unwrap();
    let report = reap_stale_job_dirs(&h.app_data);
    assert_eq!(report.removed, 1);
    assert_zero_leftovers(&h, "fm-quit", "app quit during export");
}

#[tokio::test]
async fn memory_pressure_in_the_helper_and_low_memory_precheck_save_nothing() {
    let h = RunHarness::new("fm-mem");
    let pre = run_scenario(
        &h,
        "fm-mem-pre",
        "happy",
        probe(1024, 20 * 1024 * 1024 * 1024),
    )
    .await;
    assert_eq!(pre.state, JobState::Failed(JobErrorCode::NotEnoughMemory));
    assert_zero_leftovers(&h, "fm-mem-pre", "low memory precheck");
    let inside = run_scenario(&h, "fm-mem-in", "result_oom", healthy()).await;
    assert_eq!(
        inside.state,
        JobState::Failed(JobErrorCode::NotEnoughMemory)
    );
    assert_zero_leftovers(&h, "fm-mem-in", "critical memory in helper");
}

#[tokio::test]
async fn missing_source_names_the_clip_and_two_exports_get_busy() {
    let h = RunHarness::new("fm-src");
    let hash = "8".repeat(40);
    let req = h.base_request("fm-src", &hash); // blob never written
    let guard = acquire_export_slot(&h.registry, "fm-src").unwrap();
    assert!(
        acquire_export_slot(&h.registry, "fm-second").is_err(),
        "second export must get busy"
    );
    let snap = run_export_job(guard, req, h.deps(healthy())).await;
    assert_eq!(snap.state, JobState::Failed(JobErrorCode::CorruptMedia));
    assert!(snap.error.unwrap().message.contains("Hero Clip"));
    assert_zero_leftovers(&h, "fm-src", "source missing");
}

#[tokio::test]
async fn project_close_and_account_switch_cancel_only_the_owner_and_leave_nothing() {
    let h = RunHarness::new("fm-owner");
    let hash = "9".repeat(40);
    h.put_blob(&hash, "mp4");
    let mut req = h.base_request("fm-owner", &hash);
    req.spec["testScenario"] = serde_json::json!("hang");
    let guard = h
        .registry
        .start_heavy_scoped("fm-owner", Some(5), Some("cp_a"), Some("run_1"))
        .unwrap();
    // Another account epoch cannot cancel or see it; the owner's close cancels it.
    assert!(h.registry.cancel_snapshot_for_epoch("fm-owner", 6).is_err());
    assert!(h.registry.status_for_epoch("fm-owner", 6).is_none());
    assert!(h.registry.cancel_by_run("cp_b", "run_1", 5).is_none());
    assert!(h.registry.cancel_by_run("cp_a", "run_1", 5).is_some());
    assert!(guard.cancel_token().is_cancelled());
    drop(guard);
    drop(req);
    assert_zero_leftovers(&h, "fm-owner", "project closed or account switched");
}

#[tokio::test]
async fn export_finishes_and_registers_its_output_without_any_studio_host() {
    // The Studio host may idle out mid-export: the runner holds the frozen plan and never calls it again.
    let h = RunHarness::new("fm-host");
    let hash = "6".repeat(40);
    h.put_blob(&hash, "mp4");
    let registered = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let mut deps = h.deps(healthy());
    let seen = registered.clone();
    deps.on_complete = Arc::new(move |path| {
        let seen = seen.clone();
        Box::pin(async move {
            assert!(
                path.is_file(),
                "the output must exist before it is registered"
            );
            seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok("f".repeat(64))
        })
    });
    let guard = acquire_export_slot(&h.registry, "fm-host").unwrap();
    let snap = run_export_job(guard, h.base_request("fm-host", &hash), deps).await;
    assert_eq!(snap.state, JobState::Done, "{:?}", snap.error);
    assert_eq!(
        registered.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "registered exactly once"
    );
    let mut parts = Vec::new();
    parts_under(&h.root, &mut parts);
    assert!(parts.is_empty(), "leftover parts {parts:?}");
    assert!(!video_tmp_root(&h.app_data).join("fm-host").exists());
    assert!(!h.registry.has_active_heavy());
}
