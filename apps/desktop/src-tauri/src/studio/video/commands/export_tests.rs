use std::path::PathBuf;
use std::sync::Arc;

use serde_json::json;
use tauri::ipc::InvokeBody;

use super::export_types::{
    check_export_surface, decode_estimate_args, decode_job_id_args, decode_start_args,
    ensure_export_folder_granted, parse_host_start_plan, validate_estimate_response,
    AGENT_BUSY_EXPORT_MESSAGE,
};
use crate::studio::video::job::registry::{
    ExportOutputInfo, JobRegistry, KeepAwakeBackend, RegistryError, RevealTarget,
};
use crate::studio::video::job::run_types::RevealMetaInput;
use crate::studio::video::job::state::JobState;

struct NoopAwake;
impl KeepAwakeBackend for NoopAwake {
    fn set(&self, active: bool) -> bool {
        active
    }
}

const PID: &str = "cp_11111111-1111-1111-1111-111111111111";

#[test]
fn export_estimate_and_start_decoders_enforce_strict_validation_and_deny_unknown_fields() {
    let ok_est = decode_estimate_args(&InvokeBody::Json(json!({
        "project_id": PID,
        "size": "1080p",
        "fps": 30,
        "quality": "standard",
    })))
    .unwrap();
    assert_eq!(ok_est.fps, 30);

    let custom_est = decode_estimate_args(&InvokeBody::Json(json!({
        "project_id": PID,
        "size": { "width": 1080, "height": 1920 },
        "fps": 60,
        "quality": "draft",
    })))
    .unwrap();
    assert_eq!(custom_est.quality, "draft");

    // Reject unknown fields, invalid fps, out-of-range custom size, unknown quality, raw body.
    assert!(decode_estimate_args(&InvokeBody::Raw(vec![1, 2, 3])).is_err());
    assert!(decode_estimate_args(&InvokeBody::Json(json!({
        "project_id": PID, "size": "1080p", "fps": 30, "quality": "standard", "extra": 1
    })))
    .is_err());
    assert!(decode_estimate_args(&InvokeBody::Json(json!({
        "project_id": PID, "size": "1080p", "fps": 48, "quality": "standard"
    })))
    .is_err());
    assert!(decode_estimate_args(&InvokeBody::Json(json!({
        "project_id": PID, "size": { "width": 120, "height": 720 }, "fps": 30, "quality": "standard"
    })))
    .is_err());
    assert!(decode_estimate_args(&InvokeBody::Json(json!({
        "project_id": PID, "size": { "width": 1280, "height": 720, "extra": true }, "fps": 30, "quality": "standard"
    })))
    .is_err());

    let ok_start = decode_start_args(&InvokeBody::Json(json!({
        "project_id": PID,
        "client_id": "client_1",
        "size": "project",
        "fps": 24,
        "quality": "standard",
        "name": "Launch Demo",
        "folder": "/Users/alice/Downloads",
    })))
    .unwrap();
    assert_eq!(ok_start.name.as_deref(), Some("Launch Demo"));

    // Reject path traversal in name or folder, relative folder, bad client_id, unknown fields.
    assert!(decode_start_args(&InvokeBody::Json(json!({
        "project_id": PID, "client_id": "client_1", "size": "project", "fps": 30, "quality": "standard",
        "name": "../escape"
    })))
    .is_err());
    assert!(decode_start_args(&InvokeBody::Json(json!({
        "project_id": PID, "client_id": "client_1", "size": "project", "fps": 30, "quality": "standard",
        "name": "sub/file"
    })))
    .is_err());
    assert!(decode_start_args(&InvokeBody::Json(json!({
        "project_id": PID, "client_id": "client_1", "size": "project", "fps": 30, "quality": "standard",
        "folder": "relative/Downloads"
    })))
    .is_err());
    assert!(decode_start_args(&InvokeBody::Json(json!({
        "project_id": PID, "client_id": "client_1", "size": "project", "fps": 30, "quality": "standard",
        "folder": "/Users/alice/../etc"
    })))
    .is_err());
}

#[test]
fn job_id_estimate_response_host_start_plan_and_agent_busy_copy_are_validated() {
    assert!(decode_job_id_args(&InvokeBody::Json(json!({ "job_id": "exp_abc123" }))).is_ok());
    assert!(decode_job_id_args(&InvokeBody::Json(json!({ "job_id": "../bad" }))).is_err());
    assert!(
        decode_job_id_args(&InvokeBody::Json(json!({ "job_id": "exp_1", "extra": 1 }))).is_err()
    );

    assert!(validate_estimate_response(&json!({
        "estSeconds": 4.2,
        "estPeakMb": 220,
        "motionSeconds": 1.0,
        "bytes": 4_200_000_u64,
    }))
    .is_ok());
    assert!(validate_estimate_response(&json!({ "estSeconds": 4.2 })).is_err());

    let parsed = parse_host_start_plan(
        json!({
            "projectTitle": "Launch Cut",
            "spec": { "v": 1, "durationF": 60 },
            "motionSpans": [],
            "media": [{ "hash": "a".repeat(40), "ext": "mp4" }],
            "clips": [{ "id": "c1", "name": "Intro", "hash": "a".repeat(40), "ext": "mp4" }],
            "planHash": "b".repeat(64),
            "estimate": { "estSeconds": 2.0, "estPeakMb": 200, "motionSeconds": 0.0, "bytes": 1_500_000_u64 },
        }),
        "exp_1".into(),
        PID.into(),
        None,
        None,
        RevealMetaInput {
            thread_id: "th_1".into(),
            local_epoch: 1,
            account_epoch: 1,
        },
    )
    .unwrap();
    assert_eq!(parsed.project_title, "Launch Cut");
    assert_eq!(parsed.est_bytes, 1_500_000);
    assert_eq!(
        AGENT_BUSY_EXPORT_MESSAGE,
        "The agent is still editing the timeline."
    );
}

#[test]
fn clear_and_epoch_fencing_isolate_archived_and_active_jobs_across_accounts() {
    let registry = JobRegistry::new(Arc::new(NoopAwake));
    let g1 = registry
        .start_heavy_for_epoch("exp-acct1", Some(10))
        .unwrap();
    for st in [
        JobState::Preparing,
        JobState::Encoding,
        JobState::Verifying,
        JobState::Saving,
    ] {
        g1.transition(st).unwrap();
    }
    assert!(registry.status_for_epoch("exp-acct1", 10).is_some());
    assert!(registry.status_for_epoch("exp-acct1", 11).is_none());
    assert_eq!(
        registry.cancel_snapshot_for_epoch("exp-acct1", 11).err(),
        Some(RegistryError::NotFound)
    );
    g1.finish_detailed(
        JobState::Done,
        None,
        Some(ExportOutputInfo {
            handle: "a".repeat(64),
            project_id: PID.into(),
            file_name: "secret-project-20261120-2000.mp4".into(),
            bytes: 42,
            duration_ms: 1000,
            plan_hash: "b".repeat(64),
            loudness: None,
        }),
        Some(RevealTarget {
            project_id: PID.into(),
            thread_id: "th_1".into(),
            local_epoch: 10,
            account_epoch: 10,
            output_path: PathBuf::from("/tmp/secret.mp4"),
        }),
    )
    .unwrap();

    // Same epoch sees archived status & reveal; another epoch never sees either.
    assert!(registry.status_for_epoch("exp-acct1", 10).is_some());
    assert!(registry.reveal_target_for_epoch("exp-acct1", 10).is_some());
    assert!(registry.status_for_epoch("exp-acct1", 11).is_none());
    assert!(registry.reveal_target_for_epoch("exp-acct1", 11).is_none());

    // Active job started before clear() is cancelled and never archives into post-clear history.
    let g2 = registry
        .start_heavy_for_epoch("exp-inflight", Some(10))
        .unwrap();
    let tok = g2.cancel_token();
    registry.clear();
    assert!(tok.is_cancelled());
    assert!(!registry.has_active_heavy());
    assert!(registry.status("exp-acct1").is_none());
    assert!(registry.reveal_target("exp-acct1").is_none());
    assert!(registry.list().is_empty());
    let _ = g2.finish_detailed(JobState::Cancelled, None, None, None);
    drop(g2);
    assert!(registry.list().is_empty());
}

#[test]
fn export_folder_requires_picked_grant_and_surface_rejects_design_canvas() {
    let root = std::env::temp_dir().join(format!("exec-exp-cap-{}", uuid::Uuid::new_v4()));
    let custom_dir = root.join("custom-out");
    std::fs::create_dir_all(&custom_dir).unwrap();
    let custom_str = custom_dir.to_string_lossy().into_owned();

    assert!(ensure_export_folder_granted(None).unwrap().is_none());
    assert_eq!(
        ensure_export_folder_granted(Some(&custom_str))
            .unwrap_err()
            .code,
        "not_allowed"
    );
    crate::fs::commands::dialog::grant_picked_folder_for_test(&custom_dir);
    assert_eq!(
        ensure_export_folder_granted(Some(&custom_str)).unwrap(),
        Some(custom_dir.clone())
    );

    let canvas_proj = crate::studio::test_project::project(root.clone(), 1);
    assert_eq!(
        check_export_surface(&canvas_proj).unwrap_err().code,
        "invalid_arguments"
    );
    let editor_proj = crate::studio::state::Project {
        id: canvas_proj.id.clone(),
        slug: canvas_proj.slug.clone(),
        root: crate::studio::files::Root::EditorSaved,
        directory: root.clone(),
        wiring_dir: root.clone(),
        blob_dir: root.clone(),
        grant: canvas_proj.grant.clone(),
        generation: std::sync::atomic::AtomicU64::new(1),
        clients: std::sync::Mutex::new(std::collections::HashMap::new()),
        saved_hashes: std::sync::Mutex::new(std::collections::HashMap::new()),
        media: std::sync::Mutex::new(std::collections::HashMap::new()),
        active_generations: std::sync::atomic::AtomicUsize::new(0),
        timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
        runs: std::sync::Mutex::new(std::collections::HashMap::new()),
        touched: std::sync::Mutex::new(std::time::Instant::now()),
        watcher: std::sync::Mutex::new(None),
    };
    assert!(check_export_surface(&editor_proj).is_ok());
    let _ = std::fs::remove_dir_all(&root);
}
