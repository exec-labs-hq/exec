//! The Swarm ledger exists exactly as `ledger-schema.md` section 3b lists it, so
//! no later migration has to amend V66.

use std::collections::BTreeSet;

use rusqlite::Connection;

use super::v66_tests::connection_through;

/// `ledger-schema.md` section 3b: the columns V66 adds to an existing table.
const ADDED: &[(&str, &[&str])] = &[
    ("runs", &["message_seq", "item_budget"]),
    (
        "orchestration_workers",
        &[
            "name",
            "path",
            "max_active",
            "retry_count",
            "isolation",
            "child_worktree_id",
            "child_worktree_path",
            "port_offset",
            "base_commit_sha",
            "result_commit_sha",
            "seed_commit_sha",
            "promoted_at_ms",
            "worktree_cleaned_at_ms",
            "role_source",
            "role_snapshot_json",
            "saved_role_id",
            "save_role_request_id",
            "item_key",
            "request_sha256",
            "turn_phase",
            "idle_reason",
            "nudged_at_ms",
            "children_closed_at_ms",
            "failure_seen_at_ms",
            "dependency_inputs_json",
            "dependency_inputs_sha256",
        ],
    ),
    (
        "orchestration_queued_requests",
        &[
            "name",
            "isolation",
            "base_commit_sha",
            "depends_on_json",
            "spec_sha256",
            "role_source",
            "role_snapshot_json",
            "role_snapshot_sha256",
            "item_key",
            "request_sha256",
        ],
    ),
    ("conversations", &["failed_at_ms", "failure_seen_at_ms"]),
    (
        "mcp_conversation_capabilities",
        &["orchestration", "readback_until_ms"],
    ),
];

/// The tables V66 creates or rebuilds: their whole column list is the contract.
const REBUILT: &[(&str, &[&str])] = &[
    (
        "worktree_write_lease_fences",
        &["worktree_key", "last_fence", "updated_at_ms"],
    ),
    (
        "worktree_write_leases",
        &[
            "worktree_key",
            "run_id",
            "holder_worker_id",
            "holder_generation",
            "lease_kind",
            "fence",
            "acquired_at_ms",
            "renewed_at_ms",
            "expires_at_ms",
        ],
    ),
    (
        "orchestration_inboxes",
        &["worker_id", "acked_through", "updated_at_ms"],
    ),
    (
        "orchestration_messages",
        &[
            "message_id",
            "run_id",
            "run_seq",
            "from_kind",
            "from_worker_id",
            "from_generation",
            "from_path",
            "to_worker_id",
            "to_path",
            "relation",
            "kind",
            "authority",
            "re_message_id",
            "interrupt",
            "outcome",
            "metrics_json",
            "text",
            "artifacts_json",
            "idempotency_key",
            "lane",
            "claim_token",
            "claimed_at_ms",
            "event",
            "about_worker_id",
            "result_source",
            "resolved_at_ms",
            "resolution",
            "interrupt_started_at_ms",
            "delivery_uncertain",
            "created_at_ms",
            "delivered_at_ms",
        ],
    ),
];

fn columns(connection: &Connection, table: &str) -> BTreeSet<String> {
    connection
        .prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap()
        .query_map([table], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn names(list: &[&str]) -> BTreeSet<String> {
    list.iter().map(|name| (*name).to_owned()).collect()
}

#[test]
fn v66_columns_match_inventory() {
    let before = connection_through(65);
    let after = connection_through(66);

    for (table, expected) in ADDED {
        let added: BTreeSet<String> = columns(&after, table)
            .difference(&columns(&before, table))
            .cloned()
            .collect();
        assert_eq!(added, names(expected), "{table} columns added by V66");
        assert!(
            columns(&before, table).is_subset(&columns(&after, table)),
            "{table} must not lose a column"
        );
    }
    for (table, expected) in REBUILT {
        assert_eq!(columns(&after, table), names(expected), "{table} columns");
    }
}
