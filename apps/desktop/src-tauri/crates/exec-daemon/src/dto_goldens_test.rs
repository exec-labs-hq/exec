//! Verifies that `apps/desktop/e2e/contracts/dto-goldens.json` stays in exact
//! lockstep with canonical Rust `serde` serialization across `exec-daemon`,
//! `exec-domain`, and `exec-memory-protocol`.

mod builders;
mod regen;
mod run_page;
mod usage;
mod user_mcp;

use std::path::PathBuf;

use exec_memory_protocol::responses::{CandidateDetail, TrajectoryDetail};
use exec_memory_protocol::{
    Actor, ActorKind, AggregateSyncStatus, CandidateOrigin, CandidateRelation, CandidateStatus,
    ConfidenceLevel, CoverageLevel, MemoryCandidateRecord, MemoryEvidenceItem, MemoryOverview,
    MemoryScopeKind, ServiceHealth, TrajectoryEventRecord, TrajectoryRecord,
};
use serde_json::{json, Value};

fn goldens_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../e2e/contracts/dto-goldens.json")
}

fn canonical_rust_goldens() -> Value {
    let mut base = builders::core_domain_goldens();
    let memory_overview = MemoryOverview {
        health: ServiceHealth::Ready,
        pending_candidate_count: 1,
        total_stored_bytes: 4096,
        active_memory_count: 2,
        total_trajectory_count: 1,
        sync_state: Some(AggregateSyncStatus {
            is_syncing: false,
            active_sources_count: 0,
            queued_sources_count: 0,
            completed_sources_count: 1,
            failed_sources_count: 0,
            last_completed_sync_at: Some(1_760_000_000),
            sources: vec![],
        }),
        queued_source_count: 0,
        last_successful_sync_at: Some(1_760_000_000),
        processing_count: 1,
        attention_count: 0,
    };
    let candidate_detail = CandidateDetail {
        candidate: MemoryCandidateRecord {
            id: "cand-1".into(),
            scope_kind: MemoryScopeKind::Project,
            scope_id: Some("repo-1".into()),
            title: "Use invokeFinite for bounded IPC".into(),
            body: "All finite renderer IPC calls must use invokeFinite.".into(),
            labels: vec!["ipc".into(), "reliability".into()],
            applies_when: Some("Adding Tauri IPC commands".into()),
            refs: vec!["apps/desktop/ui/platform/tauri/client.ts".into()],
            status: CandidateStatus::Pending,
            origin: CandidateOrigin::Scan,
            confidence: 0.92,
            confidence_level: ConfidenceLevel::High,
            created_at: 1_760_000_000,
            reviewed_at: None,
            source_trajectory_id: Some("traj-1".into()),
            relation: CandidateRelation::New,
            target_memory_id: None,
            writer_harness_id: Some("codex".into()),
            scores: None,
        },
        evidence: vec![MemoryEvidenceItem {
            id: "ev-1".into(),
            memory_id: None,
            candidate_id: Some("cand-1".into()),
            trajectory_id: Some("traj-1".into()),
            event_id: Some("tev-1".into()),
            summary: "Verified 45s watchdog deadline on finite IPC calls.".into(),
            excerpt: Some("export const FINITE_COMMAND_TIMEOUT_MS = 45_000;".into()),
            role: Some("assistant".into()),
            tool_name: Some("read".into()),
            harness_id: Some("codex".into()),
            occurred_at: Some(1_760_000_000),
        }],
    };
    let trajectory_detail = TrajectoryDetail {
        trajectory: Some(TrajectoryRecord {
            id: "traj-1".into(),
            harness_id: "codex".into(),
            native_session_id: "sess-1".into(),
            project_id: Some("repo-1".into()),
            started_at: 1_760_000_000,
            ended_at: Some(1_760_000_600),
            outcome: "completed".into(),
            coverage: CoverageLevel::Complete,
            title: "Audit IPC timeouts".into(),
            summary: Some("Ensure every unary IPC call uses invokeFinite.".into()),
            visible_event_count: 1,
            scan_points: Some(85),
            judgement: None,
            judged_at: None,
            processing: None,
        }),
        events: vec![TrajectoryEventRecord {
            id: "tev-1".into(),
            trajectory_id: "traj-1".into(),
            logical_key: "turn-1".into(),
            sequence: 1,
            occurred_at: 1_760_000_100,
            event_kind: "assistant_message".into(),
            role: Some("assistant".into()),
            tool_name: None,
            content_redacted: Some("Checked client.ts timeout handling.".into()),
            result_summary: None,
            outcome: Some("ok".into()),
            truncated: false,
            story_role: Some("resolution".into()),
            story_role_source: Some("heuristic".into()),
        }],
        next_cursor: None,
    };
    let _ = Actor {
        kind: ActorKind::User,
        harness_id: None,
    };
    let memory_entries = json!({
        "MemoryOverview": serde_json::to_value(memory_overview).unwrap(),
        "MemoryCandidateDetail": serde_json::to_value(candidate_detail).unwrap(),
        "TrajectoryDetail": serde_json::to_value(trajectory_detail).unwrap(),
    });
    let obj = base.as_object_mut().unwrap();
    let extra = [
        memory_entries,
        run_page::golden(),
        usage::golden(),
        user_mcp::golden(),
    ];
    for (k, v) in extra
        .iter()
        .flat_map(|entries| entries.as_object().unwrap())
    {
        obj.insert(k.clone(), v.clone());
    }
    base
}

#[test]
fn dto_goldens_match_rust_serde_representations() {
    let path = goldens_path();
    let rust_goldens = canonical_rust_goldens();
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read dto-goldens.json at {}: {error}", path.display()));
    let mut committed: Value =
        serde_json::from_str(&raw).expect("dto-goldens.json must be valid JSON");

    let mut verified_keys = regen::keys(&rust_goldens);
    let shell_keys = regen::SHELL_KEYS.map(String::from).into_iter().collect();
    assert!(
        verified_keys.is_disjoint(&shell_keys),
        "golden ownership must be disjoint"
    );
    assert_eq!(
        verified_keys.len(),
        16,
        "daemon owns exactly 16 canonical DTOs"
    );
    verified_keys.extend(shell_keys.iter().cloned());
    if regen::regen_from_env() {
        let stored_keys = regen::keys(&committed);
        assert!(stored_keys.is_subset(&verified_keys) && shell_keys.is_subset(&stored_keys));
        regen::write_entries(&path, &mut committed, &rust_goldens);
    }
    assert_eq!(
        verified_keys,
        regen::keys(&committed),
        "daemon and shell serialization tests must cover the exact golden key set"
    );

    regen::assert_entries_match(&committed, &rust_goldens);
}
