use std::collections::BTreeSet;
use std::path::Path;

use super::*;

#[path = "no_legacy_surface_support.rs"]
pub(in crate::store) mod support;

use support::{
    assert_phrases_are_absent, assert_tokens_are_absent, collect_live_text_files,
    legacy_module_remains, repository_root,
};

// V39 recreates worker-supporting tables and its in-flight lease by name.
// V39 preservation tests own their structural proof; this checks names gone.
const ABSENT_TABLES: &[&str] = &[
    "legacy_plan_scopes_v18",
    "loop_admission_decisions",
    "loop_availability",
    "loop_notification_effects",
    "loop_run_jobs",
    "loop_runs",
    "loop_sync_outbox",
    "loop_workspaces",
    "orchestration_mailbox",
    "orchestration_processed_requests",
    "orchestration_runs",
    "orchestration_worker_delivery_outcomes",
    "orchestration_worker_questions",
    "orchestration_worker_reports",
    "plan_implementation_worktrees",
    "plan_worktree_bindings",
];

// The loops table becomes `loops` in V63. It must never regain the retired
// Loop system's columns.
const LEGACY_LOOP_COLUMNS: &[&str] = &["loop_type", "outbox"];

const REMOVED_OPERATIONS: &[&str] = &[
    "cloud_loop_get",
    "cloud_loop_list",
    "cloud_loop_runs",
    "exec_acknowledge_loop_attention",
    "exec_bind_plan_worktree",
    "exec_claim_plan_implementation_worktree",
    "exec_create_loop",
    "exec_delete_loop",
    "exec_get_loop",
    "exec_get_plan_implementation_worktree",
    "exec_list_loop_runs",
    "exec_list_loop_workspaces",
    "exec_list_loops",
    "exec_list_plan_worktree_bindings",
    "exec_loop_diagnostics",
    "exec_materialize_plan_implementation_snapshot",
    "exec_open_loop_run",
    "exec_read_loop_run_report",
    "exec_recover_plan_worktree_bindings",
    "exec_release_unusable_plan_implementation_worktree",
    "exec_retry_loop_run",
    "exec_retry_loop_sync",
    "exec_scan_worktree_plans",
    "exec_start_loop_run",
    "exec_stop_loop_run",
    "exec_update_loop",
    "orchestration_acknowledge_run",
    "orchestration_get_delegation_status",
    "orchestration_list_workers",
    "orchestration_resume_wakes",
    "orchestration_ask_parent",
    "orchestration_delegation_catalog",
    "orchestration_report_worker",
    "orchestration_send_worker_message",
    "orchestration_start_delegated_worker",
    "orchestration_start_ephemeral_worker",
    "orchestration_start_terminal_worker",
    "orchestration_start_worker",
    "orchestration_thread_agents",
    "run_delegation_status",
];

const RETIRED_PHRASES: &[&str] = &[
    "orchestration run",
    "plan implementation",
    "plan status",
    "work_item",
    "effort_id",
];

const DELETED_PATHS: &[&str] = &[
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/cloud_loops.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/loops/outbox.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/loops/reaper.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/loops/starter/mod.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/loops/sync.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/root/implementation_worktrees.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/root/plan_bindings.rs",
    "apps/desktop/ui/entities/workspace-tab/model/plan-tabs.ts",
    "apps/desktop/ui/features/loops/components/LoopDetailRunRow.tsx",
    "apps/desktop/ui/features/loops/components/LoopDetailRunState.tsx",
    "apps/desktop/ui/features/loops/components/LoopDetailRunsTab.tsx",
    "apps/desktop/ui/features/loops/model/loop-activity.ts",
    "apps/desktop/ui/features/loops/model/loop-run-presentation.ts",
    "apps/desktop/ui/features/loops/model/team-loops.ts",
    "apps/desktop/ui/features/loops/screens/TeamLoopDetail.tsx",
    "apps/desktop/ui/features/loops/screens/TeamLoopNotice.tsx",
    "apps/desktop/ui/features/loops/screens/TeamLoops.tsx",
    "apps/desktop/ui/features/plans/api/projector.ts",
    "apps/desktop/ui/features/plans/api/worktrees.ts",
    // Swarm demolition: the `execctl` CLI, the signed file channel, in-memory
    // HMAC delegation grants, and the legacy mailbox ledger never return.
    "apps/desktop/src-tauri/crates/exec-cli",
    "apps/desktop/src-tauri/crates/exec-daemon/src/delegation",
    "apps/desktop/src-tauri/crates/exec-daemon/src/delegation.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/harness_stream/session_delegation.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/orchestration/delegation",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/orchestration/delegation.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/orchestration/file_channel",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/orchestration/file_channel.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/orchestration/workers.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/file_signing.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/offline_delegation_tests.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/exec/file_channel.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/orchestration/delegation.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/orchestration/managed.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/orchestration/file_channel",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/orchestration/file_channel.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/orchestration/mailbox.rs",
    "packages/core/src/harness-host/transport/delegationEnvironment.ts",
    "packages/core/test/harnessDelegationEnvironment.test.ts",
];

const PROTOCOL_ARTIFACTS: &[&str] = &[
    "packages/core/src/exec-protocol/operations.contract.json",
    "packages/core/src/exec-protocol/command-inventory.generated.json",
    "packages/core/src/exec-protocol/operation-manifest.generated.ts",
    "packages/core/src/exec-protocol/protocol.generated.ts",
    "packages/core/src/exec-protocol/protocol.schema.json",
];

const LIVE_TEXT_ROOTS: &[&str] = &[
    "apps/desktop/src-tauri/crates/exec-daemon/src",
    "apps/desktop/src-tauri/crates/exec-domain/src",
    "apps/desktop/ui",
    "docs",
    "packages/core/src/exec-protocol",
];

#[test]
fn no_legacy_surface_remains() {
    let repository = repository_root();

    assert_dropped_tables_are_absent();
    assert_missing_paths(&repository, DELETED_PATHS);

    let protocol_files = PROTOCOL_ARTIFACTS
        .iter()
        .map(|path| repository.join(path))
        .collect::<Vec<_>>();
    assert_tokens_are_absent(&protocol_files, REMOVED_OPERATIONS, "protocol artifacts");

    let live_files = collect_live_text_files(&repository, LIVE_TEXT_ROOTS);
    assert_tokens_are_absent(&live_files, REMOVED_OPERATIONS, "live source");
    assert_phrases_are_absent(&live_files, RETIRED_PHRASES);
}

fn assert_dropped_tables_are_absent() {
    let store = Store::open_in_memory().expect("current schema");
    let connection = store.connection.lock().expect("store connection");
    let mut statement = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .expect("table listing");
    let tables = statement
        .query_map([], |row| row.get::<_, String>(0))
        .expect("table rows")
        .map(Result::unwrap)
        .collect::<BTreeSet<_>>();

    let remaining = ABSENT_TABLES
        .iter()
        .filter(|name| tables.contains::<str>(*name))
        .copied()
        .collect::<Vec<_>>();
    assert!(
        remaining.is_empty(),
        "dropped tables remain in the current schema: {}",
        remaining.join(", ")
    );

    let legacy_columns = LEGACY_LOOP_COLUMNS
        .iter()
        .filter(|name| {
            connection
                .query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('loops') WHERE name = ?1",
                    [name],
                    |row| row.get::<_, i64>(0),
                )
                .expect("loops column probe")
                > 0
        })
        .copied()
        .collect::<Vec<_>>();
    assert!(
        legacy_columns.is_empty(),
        "the loops table carries columns of the retired Loop system: {}",
        legacy_columns.join(", ")
    );
}

fn assert_missing_paths(repository: &Path, paths: &[&str]) {
    let remaining = paths
        .iter()
        .filter(|path| legacy_module_remains(&repository.join(path)))
        .copied()
        .collect::<Vec<_>>();
    assert!(
        remaining.is_empty(),
        "deleted legacy modules remain: {}",
        remaining.join(", ")
    );
}
