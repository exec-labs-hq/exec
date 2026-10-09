//! Exact selectors and cursors obey the bound note catalog.
#[path = "support/note_reads.rs"]
mod note_reads;
use exec_memory_protocol::*;
use exec_memoryd::db::queries_memory_state::archive_memory;
use note_reads::{fixture, memory_v2, retrieve};
#[tokio::test]
async fn exact_reads_apply_scope_status_and_trusted_checkout() {
    let (_root, db, checkout, project, personal) = fixture();
    let request = RetrieveRequest {
        id: Some(project.id.clone()),
        ..Default::default()
    };
    assert!(retrieve(&db, request.clone(), None)
        .await
        .unwrap()
        .items
        .is_empty());
    assert!(retrieve(
        &db,
        RetrieveRequest {
            scope: RetrievalScope::Personal,
            ..request.clone()
        },
        Some(checkout.clone())
    )
    .await
    .unwrap()
    .items
    .is_empty());
    let page = retrieve(&db, request.clone(), Some(checkout.clone()))
        .await
        .unwrap();
    assert_eq!(page.items[0].id, project.id);
    assert_eq!(page.items[0].content_hash.len(), 64);
    assert!(std::path::Path::new(&page.items[0].path).is_absolute());
    db.with_writer(|conn| {
        archive_memory(conn, &project.id, &Actor::user(), Via::Ui).unwrap();
    });
    assert!(retrieve(&db, request.clone(), Some(checkout.clone()))
        .await
        .unwrap()
        .items
        .is_empty());
    let archived = retrieve(
        &db,
        RetrieveRequest {
            status: RetrievalStatus::Archived,
            detail: RetrievalDetail::Full,
            ..request
        },
        Some(checkout.clone()),
    )
    .await
    .unwrap();
    assert_eq!(archived.items[0].revision, 2);
    assert!(archived.items[0]
        .lines
        .as_ref()
        .unwrap()
        .iter()
        .any(|line| line == "status: active"));
    let filename = std::path::Path::new(project.path.as_ref().unwrap())
        .file_name()
        .unwrap()
        .to_str()
        .unwrap();
    assert!(retrieve(
        &db,
        RetrieveRequest {
            path: Some(filename.into()),
            ..Default::default()
        },
        Some(checkout.clone())
    )
    .await
    .unwrap()
    .items
    .is_empty());
    assert!(retrieve(
        &db,
        RetrieveRequest {
            path: Some("../outside.md".into()),
            ..Default::default()
        },
        Some(checkout.clone())
    )
    .await
    .is_err());
    assert!(retrieve(
        &db,
        RetrieveRequest {
            id: Some(personal.id),
            scope: RetrievalScope::Project,
            ..Default::default()
        },
        Some(checkout.clone())
    )
    .await
    .unwrap()
    .items
    .is_empty());
    let other = db.with_writer(|conn| memory_v2::project(conn, "other"));
    assert!(matches!(
        retrieve(
            &db,
            RetrieveRequest {
                project_id: Some(other.project_id),
                ..Default::default()
            },
            Some(checkout)
        )
        .await,
        Err(MemoryProtocolError::Unauthorized(_))
    ));
}

#[tokio::test]
async fn paging_filters_and_digest_changes_are_visible() {
    let (_root, db, checkout, project, _) = fixture();
    let first = retrieve(
        &db,
        RetrieveRequest {
            limit: Some(1),
            ..Default::default()
        },
        Some(checkout.clone()),
    )
    .await
    .unwrap();
    assert_eq!(first.total, 2);
    assert!(first.truncated);
    let cursor = first.next_cursor.unwrap();
    let second = retrieve(
        &db,
        RetrieveRequest {
            limit: Some(1),
            cursor: Some(cursor.clone()),
            ..Default::default()
        },
        Some(checkout.clone()),
    )
    .await
    .unwrap();
    assert_eq!(second.items.len(), 1);
    assert!(second.next_cursor.is_none());
    let filtered = retrieve(
        &db,
        RetrieveRequest {
            labels: vec!["SETUP".into()],
            updated_since: Some("2000-01-01T00:00:00Z".into()),
            ..Default::default()
        },
        Some(checkout.clone()),
    )
    .await
    .unwrap();
    assert_eq!(filtered.items[0].id, project.id);
    assert!(retrieve(
        &db,
        RetrieveRequest {
            query: Some("zzzxqv".into()),
            ..Default::default()
        },
        Some(checkout.clone())
    )
    .await
    .unwrap()
    .items
    .is_empty());
    let path = project.path.unwrap();
    let original = std::fs::read_to_string(&path).unwrap();
    std::fs::write(
        &path,
        original.replace("project command", "project recipe "),
    )
    .unwrap();
    assert!(matches!(
        retrieve(
            &db,
            RetrieveRequest {
                cursor: Some(cursor),
                limit: Some(1),
                ..Default::default()
            },
            Some(checkout.clone())
        )
        .await,
        Err(MemoryProtocolError::Conflict(_))
    ));
    let fresh = retrieve(
        &db,
        RetrieveRequest {
            id: Some(project.id),
            detail: RetrievalDetail::Full,
            ..Default::default()
        },
        Some(checkout),
    )
    .await
    .unwrap();
    assert_eq!(fresh.items[0].revision, 1);
    assert!(fresh.items[0].lines.as_ref().unwrap()[0].contains("recipe"));
}
