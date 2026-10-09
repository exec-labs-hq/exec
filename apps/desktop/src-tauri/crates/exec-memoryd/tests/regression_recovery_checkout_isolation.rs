//! Project target failures are isolated while database/configuration failures stay fatal.
use exec_memory_protocol::{
    Actor, MemoryDraft, MemoryProtocolError, MemoryRecord, MemoryScopeKind, RawDraft, Via,
};
use exec_memoryd::db::{self, queries_memory, write_operations};
use rusqlite::Connection;
use std::path::PathBuf;

const STOP_RECEIPTS: &str =
    "CREATE TRIGGER stop_receipts BEFORE INSERT ON memory_operation_receipts
    BEGIN SELECT RAISE(ABORT,'injected receipt crash'); END";

fn draft(scope: Option<&str>, line: &str) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: line.into(),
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

fn init_checkout(path: &std::path::Path) {
    std::fs::create_dir(path).unwrap();
    assert!(std::process::Command::new("git")
        .args(["init", "--quiet"])
        .arg(path)
        .status()
        .unwrap()
        .success());
}

struct Pending {
    temp: tempfile::TempDir,
    checkout: PathBuf,
    scope: String,
    conn: Connection,
    project: MemoryRecord,
}

impl Pending {
    fn new() -> Self {
        Self::with_origin(false)
    }

    fn with_origin(add_origin: bool) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let checkout = temp.path().join("checkout");
        init_checkout(&checkout);
        if add_origin {
            assert!(std::process::Command::new("git")
                .args([
                    "remote",
                    "add",
                    "origin",
                    "https://example.com/recovery.git"
                ])
                .current_dir(&checkout)
                .status()
                .unwrap()
                .success());
        }
        let root = checkout
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let scope = exec_memoryd::scope::resolve_memory_scope(&root).unwrap();
        let mut conn = Connection::open_in_memory().unwrap();
        db::run_migrations(&mut conn).unwrap();
        for path in ["notes", "recovery"] {
            std::fs::create_dir(temp.path().join(path)).unwrap();
        }
        db::note_runtime::configure(
            &conn,
            &temp.path().join("notes"),
            &temp.path().join("recovery"),
        )
        .unwrap();
        exec_memoryd::projects::register_project_root(&conn, &scope, &root).unwrap();
        let project = queries_memory::create(
            &conn,
            &draft(Some(&scope), "Project original"),
            &Actor::user(),
            Via::Ui,
            None,
            None,
        )
        .unwrap();
        let personal = queries_memory::create(
            &conn,
            &draft(None, "Personal original"),
            &Actor::user(),
            Via::Ui,
            None,
            None,
        )
        .unwrap();
        conn.execute_batch(STOP_RECEIPTS).unwrap();
        for (record, scope, operation) in [
            (&project, Some(scope.as_str()), "a-unavailable"),
            (&personal, None, "b-personal"),
        ] {
            assert!(queries_memory::update_checked_operation(
                &conn,
                &record.id,
                &draft(scope, "Updated fact"),
                record.read_ref.as_ref(),
                &Actor::user(),
                Via::Ui,
                Some(operation)
            )
            .is_err());
        }
        conn.execute_batch("DROP TRIGGER stop_receipts").unwrap();
        Self {
            temp,
            checkout,
            scope,
            conn,
            project,
        }
    }

    fn state(&self, operation: &str) -> String {
        self.conn
            .query_row(
                "SELECT state FROM memory_write_operations WHERE operation_id=?1",
                [operation],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn assert_isolated(&mut self) {
        write_operations::recover_pending(&mut self.conn)
            .expect("A checkout failure must be isolated");
        assert_eq!(self.state("a-unavailable"), "conflict");
        assert!(write_operations::receipt(&self.conn, "b-personal")
            .unwrap()
            .is_some());
        write_operations::recover_pending(&mut self.conn).unwrap();
    }

    fn retry_original(&self) {
        let done = queries_memory::update_checked_operation(
            &self.conn,
            &self.project.id,
            &draft(Some(&self.scope), "Updated fact"),
            self.project.read_ref.as_ref(),
            &Actor::user(),
            Via::Ui,
            Some("a-unavailable"),
        )
        .unwrap();
        assert_eq!(done.revision, 2);
    }

    fn assert_fatal(&mut self) {
        assert!(matches!(
            write_operations::recover_pending(&mut self.conn),
            Err(MemoryProtocolError::Internal(_))
        ));
        assert_eq!(self.state("a-unavailable"), "prepared");
        assert_eq!(self.state("b-personal"), "prepared");
        let receipts: i64 = self
            .conn
            .query_row(
                "SELECT count(*) FROM memory_operation_receipts
            WHERE operation_id IN ('a-unavailable','b-personal')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(receipts, 0);
    }
}

#[test]
fn missing_checkout_is_quarantined_and_later_personal_operation_completes() {
    let mut fixture = Pending::new();
    let moved = fixture.temp.path().join("moved-checkout");
    std::fs::rename(&fixture.checkout, &moved).unwrap();
    fixture.assert_isolated();
    // Restoring the checkout still requires an explicit retry with the original request.
    std::fs::rename(&moved, &fixture.checkout).unwrap();
    fixture.retry_original();
}

#[test]
fn replaced_checkout_is_quarantined_without_publishing_into_its_new_lane() {
    let mut fixture = Pending::new();
    let moved = fixture.temp.path().join("moved-checkout");
    std::fs::rename(&fixture.checkout, &moved).unwrap();
    init_checkout(&fixture.checkout);
    fixture.assert_isolated();
    let new_lane = fixture.checkout.join(".exec/memory");
    assert_eq!(std::fs::read_dir(&new_lane).unwrap().count(), 0);
    let filename = std::path::Path::new(fixture.project.path.as_ref().unwrap())
        .file_name()
        .unwrap();
    assert!(moved.join(".exec/memory").join(filename).is_file());
}

#[test]
fn unavailable_project_memory_directory_is_quarantined() {
    let mut fixture = Pending::new();
    let exec = fixture.checkout.join(".exec");
    let saved = fixture.checkout.join("saved-exec");
    std::fs::rename(&exec, &saved).unwrap();
    std::fs::write(&exec, "a file replaced the memory directory").unwrap();
    fixture.assert_isolated();
    std::fs::remove_file(&exec).unwrap();
    std::fs::rename(&saved, &exec).unwrap();
    fixture.retry_original();
}

#[test]
fn unsafe_checkout_marker_is_quarantined_even_when_project_identity_matches() {
    let mut fixture = Pending::with_origin(true);
    let marker = fixture.checkout.join(".git");
    let saved = fixture.temp.path().join("saved-git");
    std::fs::rename(&marker, &saved).unwrap();
    std::os::unix::fs::symlink(&saved, &marker).unwrap();
    fixture.assert_isolated();
    std::fs::remove_file(&marker).unwrap();
    std::fs::rename(&saved, &marker).unwrap();
    fixture.retry_original();
}

#[test]
fn database_effects_failure_remains_fatal_and_keeps_prepared_intents() {
    let mut fixture = Pending::new();
    fixture.conn.execute_batch(STOP_RECEIPTS).unwrap();
    fixture.assert_fatal();
}

#[test]
fn missing_runtime_configuration_remains_fatal() {
    let mut fixture = Pending::new();
    fixture
        .conn
        .execute("DELETE FROM memory_runtime_config", [])
        .unwrap();
    fixture.assert_fatal();
}

#[test]
fn invalid_runtime_directory_remains_fatal() {
    let mut fixture = Pending::new();
    let invalid = fixture.temp.path().join("not-a-notes-directory");
    std::fs::write(&invalid, "configuration error").unwrap();
    fixture
        .conn
        .execute(
            "UPDATE memory_runtime_config SET notes_root=?1",
            [invalid.to_string_lossy()],
        )
        .unwrap();
    fixture.assert_fatal();
}
