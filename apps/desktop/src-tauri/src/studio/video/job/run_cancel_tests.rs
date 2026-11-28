use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::cancel::pid_is_alive;
use super::precheck::MIN_AVAILABLE_MEMORY_BYTES;
use super::run::{acquire_export_slot, run_export_job};
use super::run_test_fixture::{ConfigurableProbe, RunHarness};
use super::run_types::{CapturePageInput, MotionSpanInput};
use super::state::{JobErrorCode, JobState};
use crate::studio::video::video_tmp_root;

fn has_any_part_files(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name().to_string_lossy().into_owned();
        name.ends_with(".part") || name.contains(".part.") || name.starts_with('.')
    })
}

#[tokio::test]
async fn cancel_in_every_state_completes_under_2s_leaving_zero_part_or_files() {
    let phases = [
        JobState::Preparing,
        JobState::Capturing,
        JobState::Encoding,
        JobState::Verifying,
        JobState::Saving,
    ];

    for target_phase in phases {
        let h = RunHarness::new(&format!("cancel-{}", target_phase.wire_name()));
        let hash = "4".repeat(40);
        h.put_blob(&hash, "mp4");

        let job_id = format!("job-cancel-{}", target_phase.wire_name());
        let mut req = h.base_request(&job_id, &hash);
        req.motion_spans = vec![MotionSpanInput {
            index: 0,
            start_f: 0,
            end_f: 30,
            opaque: false,
            clip_ids: vec!["m_0".into()],
        }];
        req.capture_page = Some(CapturePageInput {
            html: "<!DOCTYPE html><html><head></head><body><div id='root'></div></body></html>"
                .into(),
            width: 1280,
            height: 720,
            fps: 30,
            assets: Vec::new(),
            asset_keys: BTreeMap::new(),
            vendor_dir_override: None,
            needs_motion3d: false,
        });

        let reg_for_cancel = h.registry.clone();
        let job_id_for_cancel = job_id.clone();
        let cancel_started = Arc::new(std::sync::Mutex::new(None::<Instant>));
        let cs_hook = cancel_started.clone();
        let probe = Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
            disk_bytes: 20 * 1024 * 1024 * 1024,
            phase_hook: Some(Box::new(move |phase| {
                if phase == target_phase {
                    *cs_hook.lock().unwrap() = Some(Instant::now());
                    let _ = reg_for_cancel.cancel(&job_id_for_cancel);
                }
            })),
        });

        let guard = acquire_export_slot(&h.registry, &job_id).unwrap();
        let snap = run_export_job(guard, req, h.deps(probe)).await;
        let elapsed = cancel_started
            .lock()
            .unwrap()
            .expect("target phase reached")
            .elapsed();

        assert_eq!(
            snap.state,
            JobState::Cancelled,
            "cancel at {target_phase:?} must end in Cancelled"
        );
        assert!(
            elapsed < Duration::from_secs(2),
            "cancel at {target_phase:?} took {elapsed:?}"
        );
        assert!(
            !video_tmp_root(&h.app_data).join(&job_id).exists(),
            "job_dir must be deleted on cancel at {target_phase:?}"
        );
        assert!(
            !has_any_part_files(&h.downloads_dir),
            "no .part or dotfile allowed in Downloads at {target_phase:?}"
        );
        assert_eq!(
            fs::read_dir(&h.downloads_dir).unwrap().count(),
            0,
            "Downloads must stay empty on cancel at {target_phase:?}"
        );
        let events = h.events.lock().unwrap();
        assert_eq!(
            events.last().map(|e| e.state),
            Some("cancelled"),
            "last event must be cancelled at {target_phase:?}"
        );
    }
}

#[tokio::test]
async fn helper_faults_grandchild_sigterm_line_cap_corrupt_clip_and_catch_unwind() {
    let h = RunHarness::new("faults");
    let hash = "5".repeat(40);
    h.put_blob(&hash, "mp4");

    // 1. Grandchild ignoring SIGTERM is killed on cancel within 2s with 0 orphans.
    let marker = h.root.join("grandchild-pids.txt");
    let mut gc_req = h.base_request("job-gc", &hash);
    gc_req.spec["testScenario"] = serde_json::json!("grandchild");
    gc_req.spec["testMarker"] = serde_json::json!(marker.to_str().unwrap());
    let gc_guard = acquire_export_slot(&h.registry, "job-gc").unwrap();
    let reg = h.registry.clone();
    let marker_wait = marker.clone();
    let cancel_task = tokio::spawn(async move {
        for _ in 0..500 {
            if fs::read_to_string(&marker_wait).is_ok_and(|s| s.contains(',')) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let cancel_at = Instant::now();
        let _ = reg.cancel("job-gc");
        cancel_at
    });
    let gc_snap = run_export_job(
        gc_guard,
        gc_req,
        h.deps(Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
            disk_bytes: 20 * 1024 * 1024 * 1024,
            phase_hook: None,
        })),
    )
    .await;
    let cancel_at = cancel_task.await.unwrap();
    assert_eq!(gc_snap.state, JobState::Cancelled);
    assert!(cancel_at.elapsed() < Duration::from_secs(2));
    let pids: Vec<u32> = fs::read_to_string(&marker)
        .unwrap()
        .trim()
        .split(',')
        .map(|s| s.parse().unwrap())
        .collect();
    assert_eq!(pids.len(), 2);
    assert!(!pid_is_alive(pids[0]) && !pid_is_alive(pids[1]));

    // 2. 1 MB stdout without newline fails cleanly without OOM.
    let mut lc_req = h.base_request("job-lc", &hash);
    lc_req.spec["testScenario"] = serde_json::json!("line_cap");
    let lc_guard = acquire_export_slot(&h.registry, "job-lc").unwrap();
    let lc_snap = run_export_job(
        lc_guard,
        lc_req,
        h.deps(Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
            disk_bytes: 20 * 1024 * 1024 * 1024,
            phase_hook: None,
        })),
    )
    .await;
    assert_eq!(lc_snap.state, JobState::Failed(JobErrorCode::ExportFailed));

    // 3. Helper-reported corrupt_media naming clip id maps to clip display name.
    let mut cm_req = h.base_request("job-cm", &hash);
    cm_req.spec["testScenario"] = serde_json::json!("corrupt_clip");
    let cm_guard = acquire_export_slot(&h.registry, "job-cm").unwrap();
    let cm_snap = run_export_job(
        cm_guard,
        cm_req,
        h.deps(Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
            disk_bytes: 20 * 1024 * 1024 * 1024,
            phase_hook: None,
        })),
    )
    .await;
    assert_eq!(cm_snap.state, JobState::Failed(JobErrorCode::CorruptMedia));
    assert_eq!(
        cm_snap.error.unwrap().message,
        "A clip could not be read: Hero Clip. Replace it and try again."
    );

    // 4. Hang beyond deadline maps to Failed(Timeout) and kills helper.
    let mut hang_req = h.base_request("job-hang", &hash);
    hang_req.spec["testScenario"] = serde_json::json!("hang");
    let mut hang_deps = h.deps(Arc::new(ConfigurableProbe {
        mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
        disk_bytes: 20 * 1024 * 1024 * 1024,
        phase_hook: None,
    }));
    hang_deps.config.deadline_override = Some(Duration::from_millis(120));
    let hang_guard = acquire_export_slot(&h.registry, "job-hang").unwrap();
    let hang_snap = run_export_job(hang_guard, hang_req, hang_deps).await;
    assert_eq!(hang_snap.state, JobState::Failed(JobErrorCode::Timeout));

    // 5. catch_unwind catches panic inside job and maps to Failed(Internal) with plain copy.
    let panic_guard = acquire_export_slot(&h.registry, "job-panic").unwrap();
    let panic_snap = run_export_job(
        panic_guard,
        h.base_request("job-panic", &hash),
        h.deps(Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
            disk_bytes: 20 * 1024 * 1024 * 1024,
            phase_hook: Some(Box::new(|phase| {
                if phase == JobState::Encoding {
                    panic!("simulated internal export panic");
                }
            })),
        })),
    )
    .await;
    assert_eq!(panic_snap.state, JobState::Failed(JobErrorCode::Internal));
    assert_eq!(
        panic_snap.error.unwrap().message,
        "The video could not be saved. Try again."
    );
    assert!(!h.registry.has_active_heavy());
}
