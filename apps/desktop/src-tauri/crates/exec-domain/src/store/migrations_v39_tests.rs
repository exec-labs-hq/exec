use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension};

use super::*;

struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    fn create(prefix: &str) -> Self {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug, Eq, PartialEq)]
struct TableSnapshot {
    schema: Option<String>,
    rows: Vec<Vec<String>>,
}

fn fixture_connection() -> (TemporaryDirectory, Connection) {
    let root = TemporaryDirectory::create("exec-v39-preservation");
    let source =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("src/store/fixtures/preserve_v38.sqlite3");
    let database = root.0.join("exec.sqlite3");
    std::fs::copy(source, &database).unwrap();
    let connection = Connection::open(database).unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    (root, connection)
}

fn table_snapshot(connection: &Connection, table: &str) -> TableSnapshot {
    let schema = connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [table],
            |row| row.get(0),
        )
        .optional()
        .unwrap();
    let mut statement = connection
        .prepare(&format!("SELECT * FROM {}", quote_identifier(table)))
        .unwrap();
    let column_count = statement.column_count();
    let mut rows = statement.query([]).unwrap();
    let mut snapshot = Vec::new();
    while let Some(row) = rows.next().unwrap() {
        snapshot.push(
            (0..column_count)
                .map(|index| encode_value(row.get_ref(index).unwrap()))
                .collect(),
        );
    }
    TableSnapshot {
        schema,
        rows: snapshot,
    }
}

fn encode_value(value: ValueRef<'_>) -> String {
    match value {
        ValueRef::Null => "null".into(),
        ValueRef::Integer(number) => format!("integer:{number}"),
        ValueRef::Real(number) => format!("real:{:016x}", number.to_bits()),
        ValueRef::Text(value) => format!("text:{}", hex(value)),
        ValueRef::Blob(value) => format!("blob:{}", hex(value)),
    }
}

fn hex(bytes: &[u8]) -> String {
    let mut value = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        write!(&mut value, "{byte:02x}").unwrap();
    }
    value
}

fn table_names(connection: &Connection) -> Vec<String> {
    let mut statement = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap();
    statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn preserved_snapshots(
    connection: &Connection,
    dropped: &[String],
) -> BTreeMap<String, TableSnapshot> {
    table_names(connection)
        .into_iter()
        .filter(|table| table != "schema_migrations" && !dropped.contains(table))
        .map(|table| {
            let snapshot = table_snapshot(connection, &table);
            (table, snapshot)
        })
        .collect()
}

#[test]
fn v39_preserves_retained_v38_tables_and_resets_only_its_rule() {
    let (_fixture, connection) = fixture_connection();
    let transaction = connection.unchecked_transaction().unwrap();
    let dropped = v39_drop_table_names(&transaction).unwrap();
    drop(transaction);
    assert_eq!(
        dropped.join(","),
        "orchestration_delegation_receipts,orchestration_idempotency,orchestration_mailbox,orchestration_parent_wakes,orchestration_plan_decisions,orchestration_queued_requests,orchestration_role_candidates,orchestration_roles,orchestration_runs,orchestration_settings,orchestration_terminal_runtime_events,orchestration_worker_attempts,orchestration_worker_observations,orchestration_workers,plan_implementation_worktrees,plan_worktree_bindings,worktree_write_leases"
    );
    assert!(
        !table_names(&connection).contains(&"legacy_plan_scopes_v18".to_string()),
        "the preservation fixture must not retain a table absent from production"
    );

    let snapshots = preserved_snapshots(&connection, &dropped);
    let old_ledger: Vec<(i64, i64)> = connection
        .prepare("SELECT version, applied_at FROM schema_migrations WHERE version <= 38 ORDER BY version")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();

    assert_eq!(run_through(&connection, 40).unwrap(), vec![39, 40]);
    assert_eq!(
        connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
        0
    );

    for table in [
        "orchestration_runs",
        "orchestration_role_candidates",
        "orchestration_roles",
        "orchestration_settings",
        "plan_implementation_worktrees",
        "plan_worktree_bindings",
    ] {
        assert!(
            !table_names(&connection).contains(&table.to_string()),
            "dropped table still present: {table}"
        );
    }
    for table in [
        "loops",
        "loop_runs",
        "loop_run_jobs",
        "loop_run_reports",
        "loop_workspaces",
        "loop_admission_decisions",
        "loop_availability",
        "loop_notification_effects",
        "loop_sync_outbox",
    ] {
        assert!(table_names(&connection).contains(&table.to_string()));
    }
    for table in [
        "goals",
        "runs",
        "run_jobs",
        "orchestration_workers",
        "orchestration_worker_attempts",
        "orchestration_worker_observations",
        "orchestration_plan_decisions",
        "orchestration_terminal_runtime_events",
        "orchestration_mailbox",
        "orchestration_idempotency",
        "orchestration_queued_requests",
        "orchestration_delegation_receipts",
        "orchestration_parent_wakes",
        "worktree_write_leases",
    ] {
        let rows: i64 = connection
            .query_row(
                &format!("SELECT COUNT(*) FROM {}", quote_identifier(table)),
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rows, 0, "reset table is not empty: {table}");
    }
    let worker_run_fk: String = connection
        .query_row(
            "SELECT \"table\" FROM pragma_foreign_key_list('orchestration_workers') WHERE \"from\" = 'run_id'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(worker_run_fk, "runs");
    for (table, before) in snapshots {
        assert_eq!(
            table_snapshot(&connection, &table),
            before,
            "table changed: {table}"
        );
    }
    let new_ledger: Vec<(i64, i64)> = connection
        .prepare("SELECT version, applied_at FROM schema_migrations WHERE version <= 38 ORDER BY version")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(new_ledger, old_ledger);
    assert_eq!(
        applied_versions(&connection).unwrap(),
        (1..=40).collect::<Vec<_>>()
    );
}

#[test]
fn v39_goals_allow_orgless_admission_and_scope_keys_to_the_repository() {
    let (_fixture, connection) = fixture_connection();
    assert_eq!(run_through(&connection, 40).unwrap(), vec![39, 40]);

    let organization_default: String = connection
        .query_row(
            "SELECT dflt_value FROM pragma_table_info('goals') WHERE name = 'organization_id'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(organization_default, "''");

    let mut indexes = connection
        .prepare("SELECT name FROM pragma_index_list('goals') WHERE [unique] = 1")
        .unwrap();
    let unique_indexes = indexes
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .map(|index| {
            let mut columns = connection
                .prepare(&format!(
                    "SELECT name FROM pragma_index_info({})",
                    quote_identifier(&index)
                ))
                .unwrap();
            columns
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap()
                .map(Result::unwrap)
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    assert!(unique_indexes.iter().any(|columns| {
        columns
            .iter()
            .map(String::as_str)
            .eq(["repository_id", "key"])
    }));
    assert!(!unique_indexes.iter().any(|columns| {
        columns
            .iter()
            .map(String::as_str)
            .eq(["organization_id", "key"])
    }));
}
