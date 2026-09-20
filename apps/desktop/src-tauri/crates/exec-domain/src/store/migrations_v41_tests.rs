use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension};

use super::*;

const V41_PRESERVATION_FIXTURE_FINGERPRINT: &str = "9631df2f3f3d9400";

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
    let root = TemporaryDirectory::create("exec-v41-preservation");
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

fn table_names(connection: &Connection) -> Vec<String> {
    let mut statement = connection
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .unwrap();
    statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn table_snapshot(connection: &Connection, table: &str) -> TableSnapshot {
    let schema = connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name=?1",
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

fn preserved_snapshots(
    connection: &Connection,
    dropped: &[String],
) -> BTreeMap<String, TableSnapshot> {
    table_names(connection)
        .into_iter()
        // SQLite removes sequence and index statistics metadata with dropped
        // tables. `sqlite_` tables are engine bookkeeping, not retained state.
        .filter(|table| {
            table != "schema_migrations"
                && !table.starts_with("sqlite_")
                && !dropped.contains(table)
        })
        .map(|table| {
            let snapshot = table_snapshot(connection, &table);
            (table, snapshot)
        })
        .collect()
}

#[test]
fn v41_drops_only_the_rule_derived_loop_family() {
    let (_fixture, connection) = fixture_connection();
    assert_eq!(run_through(&connection, 40).unwrap(), vec![39, 40]);

    let transaction = connection.unchecked_transaction().unwrap();
    let dropped = v41_drop_table_names(&transaction).unwrap();
    drop(transaction);
    assert_eq!(
        dropped,
        vec![
            "loop_admission_decisions",
            "loop_availability",
            "loop_notification_effects",
            "loop_run_jobs",
            "loop_run_reports",
            "loop_runs",
            "loop_sync_outbox",
            "loop_workspaces",
            "loops",
        ],
    );

    let snapshots = preserved_snapshots(&connection, &dropped);
    assert!(snapshots.contains_key("worktree_write_lease_fences"));

    assert_eq!(run_through(&connection, 41).unwrap(), vec![41]);
    let remaining = table_names(&connection);
    for table in &dropped {
        assert!(
            !remaining.contains(table),
            "dropped loop table still present: {table}"
        );
    }
    assert_eq!(
        connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
        0
    );
    for (table, before) in snapshots {
        assert_eq!(
            table_snapshot(&connection, &table),
            before,
            "preserved table changed: {table}"
        );
    }
    assert_eq!(
        applied_versions(&connection).unwrap(),
        (1..=41).collect::<Vec<_>>()
    );
}

#[test]
fn v41_resolved_statements_are_frozen_against_the_preservation_fixture() {
    let (_fixture, connection) = fixture_connection();
    assert_eq!(run_through(&connection, 40).unwrap(), vec![39, 40]);

    let transaction = connection.unchecked_transaction().unwrap();
    let statements = v41_drop_statements(&transaction).unwrap();
    drop(transaction);

    assert_eq!(
        statements,
        vec![
            "DROP TABLE \"loop_admission_decisions\";",
            "DROP TABLE \"loop_availability\";",
            "DROP TABLE \"loop_notification_effects\";",
            "DROP TABLE \"loop_run_jobs\";",
            "DROP TABLE \"loop_run_reports\";",
            "DROP TABLE \"loop_runs\";",
            "DROP TABLE \"loop_sync_outbox\";",
            "DROP TABLE \"loop_workspaces\";",
            "DROP TABLE \"loops\";",
        ]
    );
    assert_eq!(
        fingerprint(&statements.join("\n")),
        V41_PRESERVATION_FIXTURE_FINGERPRINT,
        "V41's executable fixture statements must not change in place"
    );
}
