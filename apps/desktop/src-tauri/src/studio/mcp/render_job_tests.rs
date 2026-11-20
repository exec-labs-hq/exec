//! Scoped render job status, wait, cancel, run-undo, and `export.md` skill tests (`SL16`).

use std::sync::Arc;

use exec_domain::orchestration::skills::skill_files;
use serde_json::{json, Map, Value};

use super::video_render::{
    build_render_status_value, cancel_scoped_render_job, parse_render_cancel_args,
    parse_render_start_args, parse_render_status_args, wait_for_scoped_render_status,
};
use crate::studio::video::job::registry::{ExportOutputInfo, JobRegistry, KeepAwakeBackend};
use crate::studio::video::job::state::JobState;

struct NoopKeepAwake;
impl KeepAwakeBackend for NoopKeepAwake {
    fn set(&self, _active: bool) -> bool {
        true
    }
}

fn map(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

#[tokio::test]
async fn render_args_project_scoped_status_wait_cancel_and_run_undo_conformance() {
    let start = parse_render_start_args(&map(
        json!({"canvas": "cp_1", "size": "1080p", "fps": 30, "quality": "draft", "name": "teaser"}),
    ))
    .unwrap();
    assert_eq!(start.size, "1080p");
    assert_eq!(start.fps, Some(30));
    assert_eq!(start.quality, "draft");
    assert_eq!(start.name.as_deref(), Some("teaser"));

    for bad in [
        json!({"canvas": "cp_1", "size": "8k"}),
        json!({"canvas": "cp_1", "fps": 12}),
        json!({"canvas": "cp_1", "quality": "ultra"}),
        json!({"canvas": "cp_1", "name": "../escape"}),
    ] {
        assert!(parse_render_start_args(&map(bad.clone())).is_err(), "{bad}");
    }
    assert!(parse_render_status_args(&map(
        json!({"canvas": "cp_1", "job": "exp_1", "wait_s": 26.0})
    ))
    .is_err());
    assert!(parse_render_cancel_args(&map(json!({"canvas": "cp_1", "job": "../bad"}))).is_err());

    let registry = JobRegistry::new(Arc::new(NoopKeepAwake));
    let guard = registry
        .start_heavy_scoped("exp_test1", Some(7), Some("cp_proj_a"), Some("run_r1"))
        .unwrap();
    // 1-in-flight heavy-job contention
    assert!(registry.start_heavy("look_2").is_err());

    let _ = guard.transition(JobState::Preparing);
    let _ = guard.transition(JobState::Encoding);
    guard.set_progress(55);

    // Cross-project negative: cp_proj_b cannot see or cancel cp_proj_a's job!
    assert!(
        wait_for_scoped_render_status(&registry, "exp_test1", "cp_proj_b", 7, 0.0)
            .await
            .is_err()
    );
    assert!(cancel_scoped_render_job(&registry, "exp_test1", "cp_proj_b", 7).is_err());

    // Timeout on wait_s never cancels the job
    let running_snap = wait_for_scoped_render_status(&registry, "exp_test1", "cp_proj_a", 7, 0.02)
        .await
        .unwrap();
    let running_val = build_render_status_value(&running_snap);
    assert_eq!(running_val["state"], json!("running"));
    assert_eq!(running_val["phase"], json!("encoding"));
    assert_eq!(running_val["pct"], json!(55));
    assert!(!guard.cancel_token().is_cancelled());

    // Notify wakes waiter immediately when job finishes, and output exposes zero filesystem paths
    let reg_wait = registry.clone();
    let waiter = tokio::spawn(async move {
        wait_for_scoped_render_status(&reg_wait, "exp_test1", "cp_proj_a", 7, 5.0)
            .await
            .unwrap()
    });
    tokio::task::yield_now().await;
    guard.transition(JobState::Verifying).unwrap();
    guard.transition(JobState::Saving).unwrap();
    guard
        .finish_detailed(
            JobState::Done,
            None,
            Some(ExportOutputInfo {
                handle: "f".repeat(64),
                project_id: "cp_proj_a".into(),
                file_name: "teaser-20261120.mp4".into(),
                bytes: 4_200_000,
                duration_ms: 6_500,
                plan_hash: "0".repeat(64),
                loudness: None,
            }),
            None,
        )
        .unwrap();
    let done_snap = waiter.await.unwrap();
    let done_val = build_render_status_value(&done_snap);
    assert_eq!(done_val["state"], json!("done"));
    assert!(done_val.get("phase").is_none());
    assert_eq!(
        done_val["output"],
        json!({"name": "teaser-20261120.mp4", "size_bytes": 4_200_000, "duration_s": 6.5})
    );
    assert!(!done_val.to_string().contains('/'));

    // run.undo cancels active render started by run_id
    let guard_run = registry
        .start_heavy_scoped(
            "exp_run_undo",
            Some(7),
            Some("cp_proj_a"),
            Some("run_undo_1"),
        )
        .unwrap();
    let _ = guard_run.transition(JobState::Preparing);
    assert!(registry
        .cancel_by_run("cp_proj_a", "run_undo_1", 7)
        .is_some());
    assert!(guard_run.cancel_token().is_cancelled());
    drop(guard_run);

    // export.md chapter exists, < 120L, and covers required codes
    let files = skill_files("exec-video-guide").unwrap();
    let export_doc = files
        .iter()
        .find(|f| f.path == "export.md")
        .expect("export.md must exist");
    assert!(export_doc.contents.lines().count() < 120);
    for topic in [
        "canvas_render_start",
        "canvas_render_status",
        "canvas_render_cancel",
        "canvas_timeline_look",
        "not_enough_memory",
        "agent_busy",
        "disk_full",
    ] {
        assert!(export_doc.contents.contains(topic), "missing {topic}");
    }
}
