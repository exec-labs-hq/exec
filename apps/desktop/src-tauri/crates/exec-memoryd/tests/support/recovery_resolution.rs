//! Fixtures for deliberate interrupted-write resolution.
use exec_memory_protocol::{
    Actor, MemoryDraft, MemoryProtocolError, MemoryRecord, MemoryScopeKind, RawDraft, Via,
};
use exec_memoryd::db::{note_runtime, queries_memory as memories, write_resolution};
use rusqlite::Connection;

#[path = "memory_v2.rs"]
pub(crate) mod memory_v2;

pub(crate) fn draft(scope: Option<&str>, line: &str) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: "Recovery guidance".into(),
        lines: vec![line.into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: if scope.is_some() {
            MemoryScopeKind::Project
        } else {
            MemoryScopeKind::UserGlobal
        },
        scope_id: scope.map(str::to_owned),
    })
    .unwrap()
}

pub(crate) fn edit(
    conn: &Connection,
    memory: &MemoryRecord,
    line: &str,
    operation: &str,
) -> Result<MemoryRecord, MemoryProtocolError> {
    memories::update_checked_operation(
        conn,
        &memory.id,
        &draft(memory.scope_id.as_deref(), line),
        memory.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some(operation),
    )
}

pub(crate) fn stop_receipts(conn: &Connection) {
    conn.execute_batch("CREATE TRIGGER stop_receipt BEFORE INSERT ON memory_operation_receipts BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END").unwrap();
}

pub(crate) fn external_edit(memory: &MemoryRecord, before: &str, after: &str) -> Vec<u8> {
    let path = memory.path.as_ref().unwrap();
    let bytes = std::fs::read_to_string(path)
        .unwrap()
        .replace(before, after)
        .into_bytes();
    std::fs::write(path, &bytes).unwrap();
    bytes
}

pub(crate) fn token(conn: &Connection, memory: &MemoryRecord, operation: &str) -> String {
    write_resolution::list(conn, memory.read_ref.as_ref().unwrap())
        .unwrap()
        .into_iter()
        .find(|conflict| conflict.operation_id == operation)
        .unwrap()
        .resolution_token
        .unwrap()
}

pub(crate) fn state(conn: &Connection, operation: &str) -> String {
    conn.query_row(
        "SELECT state FROM memory_write_operations WHERE operation_id=?1",
        [operation],
        |row| row.get(0),
    )
    .unwrap()
}

pub(crate) fn assert_preserved(conn: &Connection, stage: &str, bytes: &[u8]) {
    let (_, recovery) = note_runtime::paths(conn).unwrap();
    let dir = recovery.join(exec_memoryd::notes::content_hash(stage.as_bytes()));
    assert!(
        std::fs::read_dir(&dir).unwrap().any(|entry| {
            std::fs::read(entry.unwrap().path()).is_ok_and(|saved| saved == bytes)
        }),
        "The reviewed bytes must remain protected in {}",
        dir.display()
    );
    assert!(dir.join("reviewed").exists());
}
