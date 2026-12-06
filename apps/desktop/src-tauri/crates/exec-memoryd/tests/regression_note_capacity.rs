//! Complete catalogs may exceed token capacity; only returned notes allocate tokens.
use crate::support::memory_v2;
use exec_memory_protocol::*;
use exec_memoryd::{
    db::{note_access, queries_memory::insert_memory_text, DbHandle},
    health::HealthTracker,
    server::dispatch::dispatch_op,
};
use std::{fs, io::Write, os::unix::fs::OpenOptionsExt, sync::Arc, time::Duration, time::Instant};

#[tokio::test]
async fn ten_thousand_notes_keep_exact_old_reads_and_ranked_write_refs_usable() {
    let root = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let old_id = db.with_writer(|conn| {
        memory_v2::configure(conn, root.path());
        let record = insert_memory_text(
            conn,
            MemoryScopeKind::UserGlobal,
            None,
            "Guidance",
            "Use pnpm for repository checks",
            &[],
        )
        .unwrap();
        let store = note_access::store(conn).unwrap();
        // This test checks capacity, not speed: the 5 s product bound is covered separately, and a loaded runner must not fail it.
        store.set_scan_budget(Duration::from_secs(120));
        let lane = store.personal_lane().unwrap();
        let template = store.get(&lane, &record.id).unwrap().note;
        fs::remove_file(record.path.unwrap()).unwrap();
        for index in 0..10_001 {
            let mut note = template.clone();
            note.id = format!("mem_{index:08x}-d086-4870-abc6-725251e8a263");
            note.title = format!("Guidance {index}");
            if index == 0 {
                note.created = "2020-01-01T00:00:00Z".into();
                note.updated = note.created.clone();
                note.revisions[0].time = note.created.clone();
            }
            // Match the mode of a note created by Exec so the first catalog
            // scan does not have to repair permissions on every fixture file.
            fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(lane.path().join(note.filename()))
                .unwrap()
                .write_all(&exec_memoryd::notes::render(&note).unwrap())
                .unwrap();
        }
        let started = Instant::now();
        let catalog = store.catalog(&lane).unwrap();
        assert!(
            catalog.complete,
            "catalog incomplete after {:?}: {} entries, {} unreadable notes; first unreadable: {:?}",
            started.elapsed(),
            catalog.entries.len(),
            catalog.unreadable.len(),
            catalog.unreadable.first(),
        );
        assert_eq!(catalog.entries.len(), 10_001);
        assert_eq!(catalog.ranked_entries().len(), 2_000);
        "mem_00000000-d086-4870-abc6-725251e8a263".to_string()
    });
    let health = Arc::new(HealthTracker::new());
    for request in [
        RetrieveRequest {
            id: Some(old_id.clone()),
            scope: RetrievalScope::Personal,
            ..Default::default()
        },
        RetrieveRequest {
            query: Some("pnpm".into()),
            scope: RetrievalScope::Personal,
            limit: Some(5),
            ..Default::default()
        },
    ] {
        let MemoryResult::Retrieve(page) = dispatch_op(
            &db,
            &health,
            MemoryOp::Retrieve {
                request,
                checkout: None,
            },
        )
        .await
        .unwrap() else {
            panic!("wrong result");
        };
        assert!(!page.items.is_empty());
        for item in page.items {
            assert!(
                !item.read_token.is_empty(),
                "private version markers cannot escape"
            );
            let reference = NoteReadRef {
                read_token: item.read_token,
                revision: item.revision,
                content_hash: item.content_hash,
            };
            db.with_writer(|conn| {
                let store = note_access::store(conn).unwrap();
                let (lane, read) = store.resolve_read(&reference).unwrap();
                assert_eq!(read.note.id, item.id);
                let saved = store
                    .set_status(
                        &lane,
                        &reference,
                        MemoryStatus::Archived,
                        None,
                        &Actor::user(),
                        Via::Ui,
                    )
                    .unwrap();
                assert_eq!(saved.note.status, MemoryStatus::Archived);
            });
        }
    }
    db.with_writer(|conn| {
        let store = note_access::store(conn).unwrap();
        let hits = exec_memoryd::search::execute_search(conn, "pnpm", None, true, 5).unwrap();
        assert_eq!(hits.len(), 5);
        let selected =
            exec_memoryd::db::queries_memory::get_memory(conn, &hits[0].memory_id, None).unwrap();
        let listed = exec_memoryd::db::queries_memory_list::list_memories(
            conn,
            Some(MemoryStatus::Active),
            None,
            None,
            5,
            None,
        )
        .unwrap();
        assert_eq!(listed.counts.all, 10_001);
        let mut draft = RawDraft {
            title: "Guidance 0".into(),
            lines: vec!["Use pnpm for repository checks".into()],
            labels: vec![],
            applies_when: None,
            refs: vec![],
            scope_kind: MemoryScopeKind::UserGlobal,
            scope_id: None,
        };
        let blocked = exec_memoryd::intake::intake_prepare(conn, draft.clone(), &Actor::user(),
            Via::Ui, None, exec_memoryd::intake::FakeJudge::unavailable()).unwrap();
        assert!(matches!(blocked,IntakeStep::Done {outcome:RememberOutcome::BlockedArchived {memory_id,..}} if memory_id==old_id));
        draft.title = "Guidance variant".into();
        let IntakeStep::Done {outcome:RememberOutcome::NeedsDecision {similar}} =
            exec_memoryd::intake::intake_prepare(conn, draft, &Actor::user(), Via::Ui, None,
                exec_memoryd::intake::FakeJudge::unavailable()).unwrap()
        else {panic!("similar notes need a decision");};
        let references = hits
            .iter()
            .map(|hit| hit.read_ref.as_ref().unwrap())
            .chain([selected.read_ref.as_ref().unwrap()])
            .chain(
                listed
                    .memories
                    .iter()
                    .map(|memory| memory.read_ref.as_ref().unwrap()),
            ).chain(similar.iter().map(|memory|memory.read_ref.as_ref().unwrap()));
        for reference in references {
            assert!(!reference.read_token.is_empty());
            store.resolve_read(reference).unwrap();
        }
    });
}
