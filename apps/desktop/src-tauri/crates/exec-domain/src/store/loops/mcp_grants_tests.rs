//! Isolation persistence, Run snapshot inheritance on resume, and custom MCP grants.

use super::*;
use crate::loops::failure::{PauseCode, PauseFacts};
use crate::loops::schedule::ScheduleState;
use crate::loops::settings::{IsolationMode, LoopSettings};
use crate::sessions::spec::{AgentStartSpec, RunIsolationSpec};
use crate::store::runs::LoopRunAdmission;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn setup() -> (Store, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_str().unwrap();
    let store = Store::open_in_memory().unwrap();
    let conn = store.lock_connection().unwrap();
    conn.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at)
           VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-1','user-1','Exec','local',?1,'main',1,1),
                 ('repo-2','user-2','Other','local',?1,'main',1,1)",
        [path],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repo-1','user-1','Main',1,1,1,'main',?1)",
        [path],
    )
    .unwrap();
    drop(conn);
    (store, dir)
}

fn save_loop(
    store: &Store,
    expected_version: Option<i64>,
    settings: &LoopSettings,
    now_ms: i64,
) -> LoopRecord {
    store
        .save_loop_definition(&SaveDefinition {
            user_id: "user-1",
            loop_id: "loop-1",
            repository_id: expected_version.is_none().then_some("repo-1"),
            expected_version,
            name: "Sandbox CI",
            goal: "Verify clean room build.",
            schedule: None,
            state: ScheduleState::Enabled,
            time_limit_seconds: 3600,
            settings: Some(settings),
            plan_ref: None,
            now_ms,
        })
        .unwrap()
}

#[test]
fn isolation_persists_normalizes_profile_and_resume_inherits_run_snapshot() {
    let (store, _dir) = setup();
    let saved = save_loop(
        &store,
        None,
        &LoopSettings {
            harness_id: Some("codex".into()),
            isolation_mode: IsolationMode::SandboxPerRun,
            sandbox_profile: None,
            ..LoopSettings::default()
        },
        NOW,
    );
    assert_eq!(saved.isolation_mode, IsolationMode::SandboxPerRun);
    assert_eq!(saved.sandbox_profile.as_deref(), Some("ubuntu-24.04-v1"));

    let LoopRunAdmission::Admitted(first) = store
        .admit_manual_loop_run("user-1", "loop-1", "req-1", NOW + 10)
        .unwrap()
    else {
        panic!("expected manual admission");
    };
    let claimed = store
        .claim_run_job("user-1", "worker-1", NOW + 11)
        .unwrap()
        .unwrap();
    assert_eq!(claimed.isolation_mode, IsolationMode::SandboxPerRun);
    assert_eq!(claimed.sandbox_profile.as_deref(), Some("ubuntu-24.04-v1"));

    let spec = AgentStartSpec::from_json(
        &store
            .run_launch("user-1", &first.id)
            .unwrap()
            .unwrap()
            .spec_json,
    )
    .unwrap();
    assert!(spec.requires.contains(&"sandbox:ubuntu-24.04-v1".into()));
    assert_eq!(
        spec.isolation,
        Some(RunIsolationSpec {
            mode: IsolationMode::SandboxPerRun,
            profile: "ubuntu-24.04-v1".into(),
            run_id: Some(first.id.clone()),
        })
    );

    assert!(store
        .record_run_sandbox_container("user-1", &first.id, "ctr-1", Some("sha256:abc"), NOW + 12)
        .unwrap());
    assert!(!store
        .record_run_sandbox_container("user-2", &first.id, "ctr-x", None, NOW + 12)
        .unwrap());
    assert!(store
        .record_run_sandbox_export(
            "user-1",
            &first.id,
            SandboxExportState::Exported,
            Some("/patches/r1.patch"),
            NOW + 13
        )
        .unwrap());

    store
        .pause_pursuit(
            "user-1",
            &first.id,
            PauseCode::Blocked,
            &PauseFacts::default(),
            None,
            NOW + 20,
        )
        .unwrap();
    let page = store
        .loop_run_page("user-1", "loop-1", &first.id, NOW + 21)
        .unwrap()
        .unwrap();
    assert_eq!(page.run.isolation_mode, IsolationMode::SandboxPerRun);
    assert_eq!(page.run.sandbox_container_id.as_deref(), Some("ctr-1"));
    assert_eq!(page.run.sandbox_image_digest.as_deref(), Some("sha256:abc"));
    assert_eq!(page.run.sandbox_export_state.as_deref(), Some("exported"));
    assert_eq!(
        page.run.sandbox_patch_path.as_deref(),
        Some("/patches/r1.patch")
    );

    // Edit Loop to ProjectWorktree; resumed pursuit must keep its SandboxPerRun snapshot.
    let current = store.loop_by_id("user-1", "loop-1").unwrap().unwrap();
    save_loop(
        &store,
        Some(current.version),
        &LoopSettings::codex_for_tests(),
        NOW + 30,
    );

    let LoopRunAdmission::Admitted(resumed) = store
        .resume_loop_pursuit(
            "user-1",
            "loop-1",
            &first.id,
            Some("Proceed."),
            "req-resume",
            NOW + 40,
        )
        .unwrap()
    else {
        panic!("expected resume admission");
    };
    let resumed_claim = store
        .claim_run_job("user-1", "worker-1", NOW + 41)
        .unwrap()
        .unwrap();
    assert_eq!(resumed_claim.run.id, resumed.id);
    assert_eq!(resumed_claim.isolation_mode, IsolationMode::SandboxPerRun);
    assert_eq!(
        resumed_claim.sandbox_profile.as_deref(),
        Some("ubuntu-24.04-v1")
    );
    let resumed_spec = AgentStartSpec::from_json(
        &store
            .run_launch("user-1", &resumed.id)
            .unwrap()
            .unwrap()
            .spec_json,
    )
    .unwrap();
    assert_eq!(
        resumed_spec.isolation,
        Some(RunIsolationSpec {
            mode: IsolationMode::SandboxPerRun,
            profile: "ubuntu-24.04-v1".into(),
            run_id: Some(resumed.id),
        })
    );
}

#[test]
fn custom_mcp_grants_enforce_optimistic_versions_revocation_and_owner_isolation() {
    let (store, _dir) = setup();
    save_loop(&store, None, &LoopSettings::codex_for_tests(), NOW);

    let v1 = store
        .upsert_loop_mcp_grant(&UpsertLoopMcpGrant {
            id: None,
            user_id: "user-1",
            loop_id: "loop-1",
            server_id: "linear",
            transport: LoopMcpTransport::Http,
            endpoint_or_command: "https://mcp.linear.app",
            args: &[],
            allowed_effects: &["read".into()],
            secret_ref: Some("keychain:linear"),
            expected_version: None,
            now_ms: NOW,
        })
        .unwrap();
    assert_eq!(v1.version, 1);
    assert!(store
        .list_loop_mcp_grants("user-2", "loop-1")
        .unwrap()
        .is_empty());
    assert!(store
        .revoke_loop_mcp_grant("user-2", "loop-1", "linear", None, NOW + 1)
        .unwrap()
        .is_none());

    let v2 = store
        .upsert_loop_mcp_grant(&UpsertLoopMcpGrant {
            id: None,
            user_id: "user-1",
            loop_id: "loop-1",
            server_id: "linear",
            transport: LoopMcpTransport::Stdio,
            endpoint_or_command: "npx",
            args: &["-y".into(), "@linear/mcp".into()],
            allowed_effects: &["read".into(), "comment".into()],
            secret_ref: None,
            expected_version: Some(1),
            now_ms: NOW + 2,
        })
        .unwrap();
    assert_eq!((v2.version, v2.transport), (2, LoopMcpTransport::Stdio));
    assert!(store
        .upsert_loop_mcp_grant(&UpsertLoopMcpGrant {
            id: None,
            user_id: "user-1",
            loop_id: "loop-1",
            server_id: "linear",
            transport: LoopMcpTransport::Http,
            endpoint_or_command: "https://mcp.linear.app",
            args: &[],
            allowed_effects: &[],
            secret_ref: None,
            expected_version: Some(1),
            now_ms: NOW + 3,
        })
        .is_err());

    let revoked = store
        .revoke_loop_mcp_grant("user-1", "loop-1", "linear", Some(2), NOW + 4)
        .unwrap()
        .unwrap();
    assert_eq!((revoked.version, revoked.revoked_at_ms), (3, Some(NOW + 4)));
    assert!(store
        .active_loop_mcp_grants("user-1", "loop-1")
        .unwrap()
        .is_empty());
    assert_eq!(
        store
            .list_loop_mcp_grants("user-1", "loop-1")
            .unwrap()
            .len(),
        1
    );
}
