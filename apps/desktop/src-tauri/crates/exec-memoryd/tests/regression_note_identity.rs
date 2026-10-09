//! A copied ID in another lane cannot substitute its body or reference for a hit.
#[path = "support/note_reads.rs"]
mod note_reads;
use exec_memory_protocol::*;
use std::{collections::BTreeSet, fs};

#[tokio::test]
async fn both_scope_hits_keep_their_original_paths_when_ids_are_copied() {
    let (_root, db, context, project, personal) = note_reads::fixture();
    db.with_writer(|conn| {
        let store = exec_memoryd::db::note_access::store(conn).unwrap();
        let personal_lane = store.personal_lane().unwrap();
        let project_lane = exec_memoryd::db::note_access::checkout_lane(&store, &context).unwrap();
        let personal_read = store.get(&personal_lane, &personal.id).unwrap();
        let project_read = store.get(&project_lane, &project.id).unwrap();
        let mut personal_note = personal_read.note;
        personal_note.body = "Use pnpm for personal checks".into();
        fs::write(
            &personal_read.path,
            exec_memoryd::notes::render(&personal_note).unwrap(),
        )
        .unwrap();
        let mut project_note = project_read.note;
        project_note.id = personal_note.id;
        project_note.body = "Use pnpm for project checks".into();
        fs::remove_file(project_read.path).unwrap();
        fs::write(
            project_lane.path().join(project_note.filename()),
            exec_memoryd::notes::render(&project_note).unwrap(),
        )
        .unwrap();
    });
    let page = note_reads::retrieve(
        &db,
        RetrieveRequest {
            query: Some("pnpm".into()),
            detail: RetrievalDetail::Full,
            ..Default::default()
        },
        Some(context),
    )
    .await
    .unwrap();
    assert_eq!(page.items.len(), 2);
    let paths = page
        .items
        .iter()
        .map(|item| &item.path)
        .collect::<BTreeSet<_>>();
    assert_eq!(paths.len(), 2, "each scored lane must retain its own note");
    for item in page.items {
        let expected = if item.scope == RetrievalScope::Personal {
            "personal"
        } else {
            "project"
        };
        assert!(item.lines.as_ref().unwrap()[0].contains(expected));
        db.with_writer(|conn| {
            let store = exec_memoryd::db::note_access::store(conn).unwrap();
            let (_, read) = store
                .resolve_read(&NoteReadRef {
                    read_token: item.read_token,
                    revision: item.revision,
                    content_hash: item.content_hash,
                })
                .unwrap();
            assert_eq!(read.path.to_string_lossy(), item.path);
        });
    }
}
