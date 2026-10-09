//! FTS is disposable; current Markdown bytes remain the authority.
#[path = "support/note_reads.rs"]
mod note_reads;
use exec_memory_protocol::*;
use exec_memoryd::db::{queries_memory::insert_memory_text, queries_memory_state::archive_memory};
use note_reads::{fixture, retrieve};
use std::{fs, path::Path};

fn request(query: &str) -> RetrieveRequest {
    RetrieveRequest {
        query: Some(query.into()),
        scope: RetrievalScope::Project,
        ..Default::default()
    }
}

#[tokio::test]
async fn fts_refreshes_same_stat_edits_reuses_rows_and_rebuilds_from_files() {
    let (_root, db, checkout, project, _) = fixture();
    let path = Path::new(project.path.as_ref().unwrap());
    let first = retrieve(&db, request("command"), Some(checkout.clone()))
        .await
        .unwrap();
    assert_eq!(first.items[0].id, project.id);
    db.with_writer(|conn| {
        let sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE name='memory_note_search'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(sql.contains("fts5"));
    });
    let original = fs::read_to_string(path).unwrap();
    let mtime = fs::metadata(path).unwrap().modified().unwrap();
    let changed = original.replace("project command", "project recipes");
    assert_eq!(changed.len(), original.len());
    fs::write(path, &changed).unwrap();
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(mtime))
        .unwrap();
    assert!(retrieve(&db, request("command"), Some(checkout.clone()))
        .await
        .unwrap()
        .items
        .is_empty());
    let fresh = retrieve(&db, request("recipes"), Some(checkout.clone()))
        .await
        .unwrap();
    assert_eq!(fresh.items[0].revision, 1);
    assert_ne!(fresh.items[0].content_hash, first.items[0].content_hash);
    let changes = db.with_writer(|conn| conn.total_changes());
    retrieve(&db, request("recipes"), Some(checkout.clone()))
        .await
        .unwrap();
    db.with_writer(|conn| {
        assert_eq!(
            conn.total_changes(),
            changes,
            "unchanged corpus must not rewrite FTS rows"
        );
        conn.execute_batch("DROP TABLE memory_note_search").unwrap();
    });
    let rebuilt = retrieve(&db, request("recipes"), Some(checkout))
        .await
        .unwrap();
    assert_eq!(rebuilt.items[0].id, project.id);
    assert_eq!(fs::read_to_string(path).unwrap(), changed);
}

#[tokio::test]
async fn fts_adds_new_notes_removes_deleted_notes_and_defaults_to_active() {
    let (_root, db, checkout, project, _) = fixture();
    retrieve(&db, request("command"), Some(checkout.clone()))
        .await
        .unwrap();
    let added = db.with_writer(|conn| {
        insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some(&checkout.project_id),
            "New recipe",
            "Use the unique quokka command",
            &["setup"],
        )
        .unwrap()
    });
    assert_eq!(
        retrieve(&db, request("quokka"), Some(checkout.clone()))
            .await
            .unwrap()
            .items[0]
            .id,
        added.id
    );
    fs::remove_file(project.path.unwrap()).unwrap();
    db.with_writer(|conn| archive_memory(conn, &added.id, &Actor::user(), Via::Ui).unwrap());
    assert!(retrieve(&db, request("command"), Some(checkout.clone()))
        .await
        .unwrap()
        .items
        .is_empty());
    db.with_writer(|conn| {
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM memory_note_search", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        )
    });
    let archived = retrieve(
        &db,
        RetrieveRequest {
            status: RetrievalStatus::Archived,
            ..request("quokka")
        },
        Some(checkout),
    )
    .await
    .unwrap();
    assert_eq!(archived.items[0].id, added.id);
}

#[tokio::test]
async fn builtin_bm25_weights_title_and_labels_over_body_only_matches() {
    let (_root, db, checkout, project, _) = fixture();
    db.with_writer(|conn| {
        fs::remove_file(project.path.unwrap()).unwrap();
        for (title, body, labels) in [
            ("Quokka", "Follow this guidance", vec![]),
            ("Guidance", "Follow this quokka guidance", vec![]),
            ("Label guidance", "Follow this guidance", vec!["quokka"]),
        ] {
            insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some(&checkout.project_id),
                title,
                body,
                &labels,
            )
            .unwrap();
        }
    });
    let hits = retrieve(&db, request("quokka"), Some(checkout))
        .await
        .unwrap();
    let titles = hits
        .items
        .iter()
        .map(|m| m.title.as_str())
        .collect::<Vec<_>>();
    assert!(
        titles.iter().position(|t| *t == "Quokka").unwrap()
            < titles.iter().position(|t| *t == "Guidance").unwrap()
    );
    assert!(
        titles.iter().position(|t| *t == "Label guidance").unwrap()
            < titles.iter().position(|t| *t == "Guidance").unwrap()
    );
}

#[tokio::test]
async fn excluded_notes_cannot_consume_limits_or_affect_the_bm25_corpus() {
    let (_root, db, checkout, project, _) = fixture();
    let eligible = db.with_writer(|conn| {
        let eligible = insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some(&checkout.project_id),
            "Quokka eligible",
            "Follow the quokka recipe",
            &["selected"],
        )
        .unwrap();
        let store = exec_memoryd::db::note_access::store(conn).unwrap();
        let lane = exec_memoryd::db::note_access::checkout_lane(&store, &checkout).unwrap();
        let active = store.get(&lane, &project.id).unwrap().note;
        archive_memory(conn, &project.id, &Actor::user(), Via::Ui).unwrap();
        let archived = store.get(&lane, &project.id).unwrap().note;
        for (template, label) in [(active, "excluded"), (archived, "selected")] {
            for index in 0..205 {
                let mut note = template.clone();
                note.id = format!("mem_{}", uuid::Uuid::new_v4());
                note.title = format!("Quokka tempting {index}");
                note.body = "quokka quokka quokka".into();
                note.labels = vec![label.into()];
                fs::write(
                    lane.path().join(note.filename()),
                    exec_memoryd::notes::render(&note).unwrap(),
                )
                .unwrap();
            }
        }
        eligible
    });
    let page = retrieve(
        &db,
        RetrieveRequest {
            labels: vec!["selected".into()],
            limit: Some(1),
            ..request("quokka")
        },
        Some(checkout),
    )
    .await
    .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].id, eligible.id);
    db.with_writer(|conn| {
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM memory_note_search", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        )
    });
}
