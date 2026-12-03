//! Recovery scans use the operation-state index on the production baseline.
use exec_memoryd::db::run_runtime_migrations_with;
use rusqlite::Connection;

#[test]
fn production_baseline_indexes_recoverable_operations() {
    let mut conn = Connection::open_in_memory().unwrap();
    run_runtime_migrations_with(&mut conn, false).unwrap();
    conn.execute_batch(
        "INSERT INTO memory_write_operations
         VALUES('completed','edit','{}',1,'completed',NULL,100,100)",
    )
    .unwrap();
    for filter in ["state='conflict'", "state IN ('prepared','conflict')"] {
        let plan: String = conn
            .query_row(
                &format!("EXPLAIN QUERY PLAN SELECT intent_json FROM memory_write_operations WHERE {filter}"),
                [],
                |row| row.get(3),
            )
            .unwrap();
        assert!(plan.contains("memory_write_operations_state_idx"), "{plan}");
    }
}
