//! Fail-before-fix tests for `studio_timeline_edit` validation, authority/grant/project fences, and responses.
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::json;
use tauri::ipc::InvokeBody;

use super::timeline::{
    check_timeline_edit_fence, decode_timeline_edit_args, validate_timeline_edit_response,
    MAX_TIMELINE_OPS, TIMELINE_EDIT_DEADLINE,
};
use crate::studio::{files::Root, state::Project, test_project};
use std::sync::Arc;
const PROJECT: &str = "cp_11111111-2222-3333-4444-555555555555";
const CLIENT: &str = "client-main";

#[test]
fn timeline_edit_deadline_is_10_seconds() {
    assert_eq!(TIMELINE_EDIT_DEADLINE, Duration::from_secs(10));
}

#[test]
fn timeline_edit_args_validate_strictly_and_cap_ops_at_64() {
    let valid = decode_timeline_edit_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "client_id": CLIENT,
        "ops": [
            {"op": "settings", "width": 1920, "height": 1080, "fps": 30},
            {"op": "track_add", "kind": "video", "name": "Main"}
        ]
    })))
    .expect("valid timeline edit args must decode");
    assert_eq!(valid.project_id, PROJECT);
    assert_eq!(valid.client_id, CLIENT);
    assert_eq!(valid.ops.len(), 2);

    // Unknown top-level field rejected (`deny_unknown_fields`).
    assert!(decode_timeline_edit_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "client_id": CLIENT,
        "ops": [{"op": "track_add", "kind": "video"}],
        "extra": true
    })))
    .is_err());

    // Raw IPC body rejected.
    assert!(decode_timeline_edit_args(&InvokeBody::Raw(vec![1, 2, 3])).is_err());

    // Empty ops array rejected (must be 1..=64).
    assert!(decode_timeline_edit_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "client_id": CLIENT,
        "ops": []
    })))
    .is_err());

    // Exactly 64 ops accepted, 65 ops (>64) rejected.
    let max_ops: Vec<_> = (0..MAX_TIMELINE_OPS)
        .map(|index| json!({"op": "track_remove", "id": format!("t_{index}")}))
        .collect();
    assert!(decode_timeline_edit_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "client_id": CLIENT,
        "ops": max_ops
    })))
    .is_ok());

    let too_many_ops: Vec<_> = (0..=MAX_TIMELINE_OPS)
        .map(|index| json!({"op": "track_remove", "id": format!("t_{index}")}))
        .collect();
    assert!(decode_timeline_edit_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "client_id": CLIENT,
        "ops": too_many_ops
    })))
    .is_err());

    // Non-object op, missing `op` discriminator, or invalid project_id/client_id rejected.
    for bad in [
        json!({"project_id": "bad", "client_id": CLIENT, "ops": [{"op": "track_add", "kind": "video"}]}),
        json!({"project_id": PROJECT, "client_id": "", "ops": [{"op": "track_add", "kind": "video"}]}),
        json!({"project_id": PROJECT, "client_id": CLIENT, "ops": ["not-an-object"]}),
        json!({"project_id": PROJECT, "client_id": CLIENT, "ops": [{}]}),
        json!({"project_id": PROJECT, "client_id": CLIENT, "ops": [{"op": "unknown_op"}]}),
        json!({"project_id": PROJECT, "client_id": CLIENT, "ops": [{"op": "place", "path": "/etc/passwd"}]}),
    ] {
        assert!(
            decode_timeline_edit_args(&InvokeBody::Json(bad.clone())).is_err(),
            "expected {bad} to fail validation"
        );
    }
}

fn editor_project(dir: PathBuf, generation: u64) -> Arc<Project> {
    let base = test_project::project(dir.clone(), generation);
    Arc::new(Project {
        id: base.id.clone(),
        slug: base.slug.clone(),
        root: Root::EditorSaved,
        directory: dir.clone(),
        wiring_dir: dir.clone(),
        blob_dir: dir,
        grant: base.grant.clone(),
        generation: std::sync::atomic::AtomicU64::new(generation),
        clients: std::sync::Mutex::new(std::collections::HashMap::new()),
        saved_hashes: std::sync::Mutex::new(std::collections::HashMap::new()),
        media: std::sync::Mutex::new(std::collections::HashMap::new()),
        active_generations: std::sync::atomic::AtomicUsize::new(0),
        timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
        runs: std::sync::Mutex::new(std::collections::HashMap::new()),
        touched: std::sync::Mutex::new(std::time::Instant::now()),
        watcher: std::sync::Mutex::new(None),
    })
}

#[test]
fn timeline_edit_fences_authority_grant_read_only_and_project_generation() {
    let dir = std::env::temp_dir().join(format!("exec-tl-cmd-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let canvas_proj = test_project::project(dir.clone(), 7);
    let project = editor_project(dir.clone(), 7);
    let other = editor_project(dir.clone(), 7);

    let valid_grant = project.grant.clone();
    // Design Canvas (`Root::Saved`) must be rejected so it can never be mutated into an Editor via IPC.
    assert_eq!(
        check_timeline_edit_fence(&canvas_proj, &canvas_proj, &valid_grant, true, 7)
            .unwrap_err()
            .code,
        "invalid_arguments"
    );
    assert!(check_timeline_edit_fence(&project, &project, &valid_grant, true, 7).is_ok());
    // Read-only grant must be refused (`read_only`).
    let mut ro_grant = valid_grant.clone();
    ro_grant.read_only = true;
    assert_eq!(
        check_timeline_edit_fence(&project, &project, &ro_grant, true, 7)
            .unwrap_err()
            .code,
        "read_only"
    );

    // Unbound/inactive client_id must be refused (`not_found`).
    assert_eq!(
        check_timeline_edit_fence(&project, &project, &valid_grant, false, 7)
            .unwrap_err()
            .code,
        "not_found"
    );

    // Mismatched grant thread/worktree/epoch must be refused.
    let mut wrong_thread = valid_grant.clone();
    wrong_thread.thread_id = "thread-other".into();
    assert!(check_timeline_edit_fence(&project, &project, &wrong_thread, true, 7).is_err());

    let mut wrong_worktree = valid_grant.clone();
    wrong_worktree.worktree = PathBuf::from("/tmp/other-worktree");
    assert!(check_timeline_edit_fence(&project, &project, &wrong_worktree, true, 7).is_err());

    // Replaced `Arc<Project>` or stale generation must be refused (`unavailable`).
    assert_eq!(
        check_timeline_edit_fence(&project, &other, &valid_grant, true, 7)
            .unwrap_err()
            .code,
        "unavailable"
    );
    assert_eq!(
        check_timeline_edit_fence(&project, &project, &valid_grant, true, 8)
            .unwrap_err()
            .code,
        "unavailable"
    );
    project.generation.store(9, Ordering::Release);
    assert_eq!(
        check_timeline_edit_fence(&project, &project, &valid_grant, true, 7)
            .unwrap_err()
            .code,
        "unavailable"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn timeline_edit_response_validator_accepts_applied_or_error_and_rejects_malformed() {
    assert!(validate_timeline_edit_response(&json!({
        "applied": 2,
        "created": ["t_1", "c_1"],
        "changed": [],
        "durationF": 90,
        "warnings": []
    }))
    .is_ok());

    assert!(validate_timeline_edit_response(&json!({
        "error": {
            "code": "overlap",
            "op_index": 1,
            "message": "Clips on track t_1 overlap."
        }
    }))
    .is_ok());

    for bad in [
        json!(null),
        json!({}),
        json!({"applied": "2", "created": [], "changed": [], "durationF": 0, "warnings": []}),
        json!({"applied": 1, "created": [], "changed": [], "durationF": 0, "warnings": [], "secret": 1}),
        json!({"error": {"code": "overlap", "op_index": "bad", "message": "x"}}),
        json!({"error": {"code": "overlap", "op_index": 0, "message": "x", "extra": 1}}),
    ] {
        assert!(
            validate_timeline_edit_response(&bad).is_err(),
            "expected {bad} to fail response validation"
        );
    }
}

#[test]
fn motion_params_allow_url_and_primitive_values_while_sources_forbid_paths_and_urls() {
    // Motion `end-card` block declares `params.url` (`03-motion-graphics.md` s4): must succeed!
    let motion_ops = InvokeBody::Json(json!({
        "project_id": PROJECT,
        "client_id": CLIENT,
        "ops": [
            {
                "op": "place",
                "track": "m_1",
                "start": 0,
                "clip": {
                    "type": "motion",
                    "dur": 90,
                    "blockId": "end-card",
                    "source": {"hash": "0123456789abcdef0123456789abcdef01234567", "ext": "html"},
                    "revision": 1,
                    "params": {"headline": "Try Exec", "cta": "Start", "url": "exec.so", "dark": true, "scale": 1.0},
                    "paramDefs": [],
                    "assets": {},
                    "scope": "full"
                }
            },
            {
                "op": "set",
                "id": "c_end",
                "patch": {"params": {"url": "exec.so/download", "cta": "Get Exec"}}
            }
        ]
    }));
    assert!(
        decode_timeline_edit_args(&motion_ops).is_ok(),
        "motion clip.params.url and patch.params.url must be accepted"
    );

    // Non-primitive param values or `path`/`url` on media/source/assets/op fields remain forbidden.
    for bad_op in [
        json!({"op": "set", "id": "c_end", "patch": {"params": {"url": {"nested": "bad"}}}}),
        json!({"op": "set", "id": "c_end", "patch": {"params": ["not-an-object"]}}),
        json!({"op": "place", "track": "m_1", "start": 0, "clip": {"type": "motion", "dur": 60, "params": {"x": null}}}),
        json!({"op": "replace_source", "id": "c_1", "src": {"url": "https://evil.example/a.mp4"}}),
        json!({"op": "place", "track": "v_1", "start": 0, "clip": {"type": "media", "dur": 60, "src": {"path": "/etc/passwd"}}}),
        json!({"op": "place", "track": "m_1", "start": 0, "clip": {"type": "motion", "dur": 60, "assets": {"logo": {"url": "https://evil.example/x.png"}}}}),
    ] {
        assert!(
            decode_timeline_edit_args(&InvokeBody::Json(json!({
                "project_id": PROJECT,
                "client_id": CLIENT,
                "ops": [bad_op]
            })))
            .is_err(),
            "expected forbidden source path/url or non-primitive param to fail: {bad_op}"
        );
    }
}
