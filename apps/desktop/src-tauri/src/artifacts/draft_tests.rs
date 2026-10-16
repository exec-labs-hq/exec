use super::files::{content_dir, Root};
use super::operations::{create_artifact, list_artifacts, publish_draft, write_artifact_files};
use super::operations_write::EditRequest;
use super::test_support::{files, grant};

#[test]
fn empty_draft_cannot_publish_but_written_content_can() {
    let (worktree, grant) = grant("empty-draft");
    let draft = create_artifact(&grant, Root::Drafts, "Draft").unwrap();
    let content = content_dir(&grant, Root::Drafts, &draft.slug).unwrap();
    assert!(publish_draft(&grant, &draft.slug, None).is_err());
    assert!(content.is_dir());
    assert!(list_artifacts(&grant, Root::Saved).unwrap().is_empty());
    assert!(!worktree.join("artifacts/draft").exists());
    write_artifact_files(
        &grant,
        Root::Drafts,
        &draft.slug,
        &EditRequest {
            writes: &files(&[("index.html", "<h1>Content</h1>")]),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    let published = publish_draft(&grant, &draft.slug, None).unwrap();
    assert_eq!(published.artifact_id, draft.artifact_id);
    assert!(!published.draft);
}

fn interrupted_first_write() -> (super::files::ArtifactGrant, super::model::ArtifactRef) {
    let (_, grant) = grant("interrupted-first-draft-write");
    let draft = create_artifact(&grant, Root::Drafts, "Recovered").unwrap();
    let content = content_dir(&grant, Root::Drafts, &draft.slug).unwrap();
    let mut initial = super::manifest::read_manifest(&content).unwrap();
    initial.updated_at = "2000-01-01T00:00:00Z".into();
    write_artifact_files(
        &grant,
        Root::Drafts,
        &draft.slug,
        &EditRequest {
            writes: &files(&[("index.html", "<h1>Committed</h1>")]),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    super::manifest::write_manifest(&content, &initial).unwrap();
    std::fs::remove_file(content.join("index.html")).unwrap();
    (grant, draft)
}

#[test]
fn committed_first_write_is_listed_as_content_despite_a_stale_manifest() {
    let (grant, draft) = interrupted_first_write();
    let row = list_artifacts(&grant, Root::Drafts)
        .unwrap()
        .into_iter()
        .find(|row| row.artifact_id.as_deref() == Some(&draft.artifact_id))
        .unwrap();
    assert_eq!(row.current_version, 1);
    assert!(!row.missing);
}

#[test]
fn committed_first_write_can_publish_despite_a_stale_manifest() {
    let (grant, draft) = interrupted_first_write();
    let published = publish_draft(&grant, &draft.slug, None).unwrap();
    let snapshot =
        super::operations::open_artifact(&grant, Root::Saved, &published.slug, None, None).unwrap();
    assert_eq!(snapshot.served_version_id.as_deref(), Some("v1"));
    let content = super::operations::read_files(
        &grant,
        Root::Saved,
        &published.slug,
        snapshot.served_version_id.as_deref(),
        &["index.html".into()],
        1024,
    )
    .unwrap();
    assert_eq!(content[0].content, "<h1>Committed</h1>");
}

#[test]
fn unreadable_history_is_never_classified_as_an_empty_draft() {
    let (_, grant) = grant("uncertain-draft-history");
    let draft = create_artifact(&grant, Root::Drafts, "Uncertain").unwrap();
    let wiring = super::files::wiring_root(&grant, Root::Drafts, &draft.slug, false).unwrap();
    std::fs::write(wiring.join("versions.json"), "invalid").unwrap();
    let row = list_artifacts(&grant, Root::Drafts)
        .unwrap()
        .into_iter()
        .find(|row| row.artifact_id.as_deref() == Some(&draft.artifact_id))
        .unwrap();
    assert!(row.missing);
    assert!(publish_draft(&grant, &draft.slug, None).is_err());
}

#[test]
fn recovered_draft_catalog_uses_the_committed_file_set_and_timestamp() {
    let (grant, draft) = interrupted_first_write();
    let row = list_artifacts(&grant, Root::Drafts)
        .unwrap()
        .into_iter()
        .find(|row| row.artifact_id.as_deref() == Some(&draft.artifact_id))
        .unwrap();
    assert_eq!(row.entry.as_deref(), Some("index.html"));
    assert_eq!(row.files, ["index.html"]);
    assert_ne!(row.updated_at.as_deref(), Some("2000-01-01T00:00:00Z"));
    // A turn that started after allocation must still see its first committed write.
    let rows = super::recent::changed_since(&grant, 946_684_801).unwrap();
    assert!(rows
        .iter()
        .any(|row| row.artifact_id.as_deref() == Some(&draft.artifact_id)));
}

#[test]
fn missing_history_is_uncertain_instead_of_an_empty_draft() {
    let (_, grant) = grant("missing-draft-history");
    let draft = create_artifact(&grant, Root::Drafts, "Uncertain").unwrap();
    let wiring = super::files::wiring_root(&grant, Root::Drafts, &draft.slug, false).unwrap();
    std::fs::remove_file(wiring.join("versions.json")).unwrap();
    let row = list_artifacts(&grant, Root::Drafts)
        .unwrap()
        .into_iter()
        .find(|row| row.artifact_id.as_deref() == Some(&draft.artifact_id))
        .unwrap();
    assert!(row.missing);
}
