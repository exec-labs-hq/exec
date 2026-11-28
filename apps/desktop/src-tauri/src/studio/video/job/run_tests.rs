use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::cancel::CancelToken;
use super::precheck::{
    required_free_disk_bytes, OsSystemProbe, SystemProbe, DISK_HEADROOM_OVERHEAD_BYTES,
    MIN_AVAILABLE_MEMORY_BYTES,
};
use super::run::{acquire_export_slot, run_export_job};
use super::run_test_fixture::{ConfigurableProbe, RunHarness};
use super::run_types::{CapturePageInput, MotionSpanInput};
use super::save::build_reveal_argv;
use super::state::{JobErrorCode, JobState, BUSY_EXPORT_MESSAGE};
use crate::studio::video::derive::queue::DeriveFuture;
use crate::studio::video::derive::{DeriveJob, DeriveRecipe, DeriveRunner, LazyDeriveWorker};
use crate::studio::video::video_tmp_root;

#[test]
fn exhaustive_state_machine_transition_matrix_and_os_system_probe() {
    let all = [
        JobState::Idle,
        JobState::Preparing,
        JobState::Capturing,
        JobState::Encoding,
        JobState::Verifying,
        JobState::Saving,
        JobState::Done,
        JobState::Cancelling,
        JobState::Cancelled,
        JobState::Failed(JobErrorCode::DiskFull),
    ];
    for from in all {
        for to in all {
            let expected = if from.is_terminal() {
                false
            } else if matches!(to, JobState::Failed(_)) {
                true
            } else {
                matches!(
                    (from, to),
                    (JobState::Cancelling, JobState::Cancelled)
                        | (
                            JobState::Idle
                                | JobState::Preparing
                                | JobState::Capturing
                                | JobState::Encoding
                                | JobState::Verifying
                                | JobState::Saving,
                            JobState::Cancelling
                        )
                        | (JobState::Idle, JobState::Preparing)
                        | (
                            JobState::Preparing,
                            JobState::Capturing | JobState::Encoding
                        )
                        | (JobState::Capturing, JobState::Encoding)
                        | (JobState::Encoding, JobState::Verifying)
                        | (JobState::Verifying, JobState::Saving)
                        | (JobState::Saving, JobState::Done)
                )
            };
            assert_eq!(from.can_transition_to(&to), expected, "{from:?} -> {to:?}");
        }
    }
    assert_eq!(
        required_free_disk_bytes(10_000_000),
        30_000_000 + DISK_HEADROOM_OVERHEAD_BYTES
    );
    let os = OsSystemProbe;
    for _ in 0..16 {
        assert!(os.available_memory_bytes().unwrap() > 64 * 1024 * 1024);
    }
    assert!(os.available_disk_bytes(&std::env::temp_dir()).unwrap() > 1024 * 1024);
}

#[tokio::test]
async fn prechecks_refuse_low_memory_disk_full_and_missing_clip_before_spawning_helper() {
    let h = RunHarness::new("precheck");
    let hash = "1".repeat(40);
    h.put_blob(&hash, "mp4");

    let low_mem_guard = acquire_export_slot(&h.registry, "job-low-mem").unwrap();
    let low_mem = run_export_job(
        low_mem_guard,
        h.base_request("job-low-mem", &hash),
        h.deps(Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES - 1,
            disk_bytes: 10 * 1024 * 1024 * 1024,
            phase_hook: None,
        })),
    )
    .await;
    assert_eq!(
        low_mem.state,
        JobState::Failed(JobErrorCode::NotEnoughMemory)
    );
    assert_eq!(
        low_mem.error.unwrap().message,
        "Not enough free memory to export. Close other apps and try again."
    );

    let disk_guard = acquire_export_slot(&h.registry, "job-disk").unwrap();
    let req = h.base_request("job-disk", &hash);
    let need = required_free_disk_bytes(req.est_bytes);
    let full = run_export_job(
        disk_guard,
        req,
        h.deps(Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES + 1024,
            disk_bytes: need - 1,
            phase_hook: None,
        })),
    )
    .await;
    assert_eq!(full.state, JobState::Failed(JobErrorCode::DiskFull));
    assert_eq!(
        full.error.unwrap().message,
        "Not enough free space to save the video."
    );

    let missing_hash = "2".repeat(40);
    let miss_guard = acquire_export_slot(&h.registry, "job-missing").unwrap();
    let miss = run_export_job(
        miss_guard,
        h.base_request("job-missing", &missing_hash),
        h.deps(Arc::new(ConfigurableProbe {
            mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
            disk_bytes: 10 * 1024 * 1024 * 1024,
            phase_hook: None,
        })),
    )
    .await;
    assert_eq!(miss.state, JobState::Failed(JobErrorCode::CorruptMedia));
    assert_eq!(
        miss.error.unwrap().message,
        "A clip could not be read: Hero Clip. Replace it and try again."
    );
}

#[tokio::test]
async fn happy_motion_and_collision_suffix_throttle_events_pause_derive_and_hide_paths() {
    let h = RunHarness::new("happy");
    let hash = "3".repeat(40);
    h.put_blob(&hash, "mp4");

    struct SlowRunner(Arc<AtomicBool>);
    impl DeriveRunner for SlowRunner {
        fn run(&self, _job: &DeriveJob, _cancel: CancelToken) -> DeriveFuture {
            let flag = self.0.clone();
            Box::pin(async move {
                flag.store(true, Ordering::Release);
                Ok(())
            })
        }
    }
    let derive_ran = Arc::new(AtomicBool::new(false));
    let derive = Arc::new(LazyDeriveWorker::new(
        Arc::new(SlowRunner(derive_ran.clone())),
        Arc::new(|_| {}),
    ));

    let mut req1 = h.base_request("job-happy-1", &hash);
    req1.motion_spans = vec![
        MotionSpanInput {
            index: 0,
            start_f: 0,
            end_f: 30,
            opaque: false,
            clip_ids: vec!["m_0".into()],
        },
        MotionSpanInput {
            index: 1,
            start_f: 60,
            end_f: 90,
            opaque: true,
            clip_ids: vec!["m_1".into()],
        },
    ];
    req1.capture_page = Some(CapturePageInput {
        html: "<!DOCTYPE html><html><head></head><body><div id='root'></div></body></html>".into(),
        width: 1280,
        height: 720,
        fps: 30,
        assets: Vec::new(),
        asset_keys: BTreeMap::new(),
        vendor_dir_override: None,
        needs_motion3d: false,
    });

    let guard1 = acquire_export_slot(&h.registry, "job-happy-1").unwrap();
    let second = match acquire_export_slot(&h.registry, "job-busy") {
        Err(err) => err,
        Ok(_) => panic!("2nd export must be busy"),
    };
    assert_eq!(second.code, "busy");
    assert_eq!(second.message, BUSY_EXPORT_MESSAGE);

    let derive_in_hook = derive.clone();
    let ran_in_hook = derive_ran.clone();
    let src_blob = h.media_dir.join(format!("{hash}.mp4"));
    let derived_root = h.root.join("derived");
    let mut deps1 = h.deps(Arc::new(ConfigurableProbe {
        mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
        disk_bytes: 20 * 1024 * 1024 * 1024,
        phase_hook: Some(Box::new(move |phase| {
            if phase == JobState::Preparing {
                derive_in_hook.enqueue(DeriveJob {
                    project_id: "p1".into(),
                    derived_root: derived_root.clone(),
                    source_path: src_blob.clone(),
                    hash: "3".repeat(40),
                    recipe: DeriveRecipe::PosterV1,
                    cap_bytes: 64 * 1024 * 1024,
                    referenced_hashes: Default::default(),
                    live_hashes: None,
                });
            }
            if phase == JobState::Encoding {
                assert!(
                    !ran_in_hook.load(Ordering::Acquire),
                    "derive must stay paused during export"
                );
            }
        })),
    }));
    deps1.derive = Some(derive.clone());

    let snap1 = run_export_job(guard1, req1, deps1).await;
    for _ in 0..40 {
        if derive_ran.load(Ordering::Acquire) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        derive_ran.load(Ordering::Acquire),
        "derive must resume after export completes"
    );
    derive.shutdown();
    assert_eq!(snap1.state, JobState::Done);
    assert_eq!(snap1.pct, 100);
    let out1 = snap1.output.as_ref().expect("output handle");
    assert_eq!(out1.file_name, "my-launch-cut-20261120-1900.mp4");
    assert!(!out1.handle.contains('/'));
    assert!(h
        .downloads_dir
        .join("my-launch-cut-20261120-1900.mp4")
        .is_file());
    assert!(!video_tmp_root(&h.app_data).join("job-happy-1").exists());
    assert_eq!(h.awake.0.lock().unwrap().as_slice(), &[true, false]);

    let reveal = h
        .registry
        .reveal_target("job-happy-1")
        .expect("reveal target");
    let (bin, argv) = build_reveal_argv(&reveal.output_path).expect("reveal argv");
    assert_eq!(bin, "/usr/bin/open");
    assert_eq!(argv[0], "-R");
    assert_eq!(Path::new(&argv[1]), reveal.output_path.as_path());

    let recorded = h.events.lock().unwrap().clone();
    let states: Vec<&str> = recorded.iter().map(|e| e.state).collect();
    for s in [
        "preparing",
        "capturing",
        "encoding",
        "verifying",
        "saving",
        "done",
    ] {
        assert!(states.contains(&s), "missing {s} in {states:?}");
    }
    assert!(recorded.iter().filter(|e| e.state == "encoding").count() <= 3);

    let guard2 = acquire_export_slot(&h.registry, "job-happy-2").unwrap();
    let probe2 = Arc::new(ConfigurableProbe {
        mem_bytes: MIN_AVAILABLE_MEMORY_BYTES * 2,
        disk_bytes: 20 * 1024 * 1024 * 1024,
        phase_hook: None,
    });
    let snap2 = run_export_job(guard2, h.base_request("job-happy-2", &hash), h.deps(probe2)).await;
    let name2 = snap2.output.unwrap().file_name;
    assert_eq!(name2, "my-launch-cut-20261120-1900-2.mp4");
    assert!(h.downloads_dir.join(&name2).is_file());
}
