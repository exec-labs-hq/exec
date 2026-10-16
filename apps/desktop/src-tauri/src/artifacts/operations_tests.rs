use super::{
    artifact_row, create_artifact, discard_draft, find_artifact, list_artifacts, open_artifact,
    patch_artifact_file, publish_draft, read_files, rename_artifact, write_artifact_files,
    FilePatchEdit,
};
use crate::artifacts::files::Root;
use crate::artifacts::operations_write::EditRequest;
use crate::artifacts::test_support::{files, grant};

fn put(
    grant: &crate::artifacts::files::ArtifactGrant,
    root: Root,
    slug: &str,
    pairs: &[(&str, &str)],
) {
    write_artifact_files(
        grant,
        root,
        slug,
        &EditRequest {
            writes: &files(pairs),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
}

#[test]
fn create_write_version_and_wiring_layout_follow_contract() {
    let (worktree, grant) = grant("lifecycle");
    let created = create_artifact(&grant, Root::Saved, "Sprint Metrics").unwrap();
    assert_eq!(created.slug, "sprint-metrics");

    assert!(worktree
        .join("artifacts/sprint-metrics/artifact.json")
        .is_file());
    assert!(worktree
        .join(".exec/artifacts/sprint-metrics/versions.json")
        .is_file());
    assert!(worktree
        .join(".exec/artifacts/sprint-metrics/local")
        .is_dir());
    let gitignore = std::fs::read_to_string(worktree.join(".exec/.gitignore")).unwrap();
    assert!(gitignore.contains("artifacts/*/local/"));

    let v1 = write_artifact_files(
        &grant,
        Root::Saved,
        &created.slug,
        &EditRequest {
            writes: &files(&[
                ("index.html", "<h1 id=\"heading\">Sprint 42</h1>"),
                ("styles/app.css", "body { color: #111; }"),
                ("data/metrics.json", r#"{"velocity":84}"#),
            ]),
            deletes: &[],
            summary: Some("Initial dashboard\nAdded velocity chart"),
            title: None,
        },
    )
    .unwrap();
    assert_eq!((v1.id.as_str(), v1.number), ("v1", 1));
    assert_eq!(
        v1.summary,
        vec!["Initial dashboard", "Added velocity chart"]
    );

    let edit = FilePatchEdit {
        old_text: "Sprint 42".into(),
        new_text: "Sprint 43".into(),
    };
    let v2 = patch_artifact_file(
        &grant,
        Root::Saved,
        &created.slug,
        "index.html",
        &[edit],
        Some("Bump"),
    )
    .unwrap();
    assert_eq!(v2.id, "v2");

    let latest = open_artifact(&grant, Root::Saved, &created.slug, None, None).unwrap();
    assert_eq!((latest.current_version, latest.versions.len()), (2, 2));
    assert_eq!(latest.entry.as_deref(), Some("index.html"));
    assert_eq!(latest.served_version_id, None);
    assert_eq!(latest.active_version_id.as_deref(), Some("v2"));

    let old = open_artifact(&grant, Root::Saved, &created.slug, None, Some("v1")).unwrap();
    assert_eq!(old.served_version_id.as_deref(), Some("v1"));
    let content = read_files(
        &grant,
        Root::Saved,
        &created.slug,
        Some("v1"),
        &["index.html".into()],
        1024,
    )
    .unwrap();
    assert!(content[0].content.contains("Sprint 42"));
    assert!(open_artifact(&grant, Root::Saved, &created.slug, None, Some("v9")).is_err());
    assert!(open_artifact(&grant, Root::Saved, &created.slug, None, Some("../x")).is_err());
}

#[test]
fn draft_publish_keeps_identity_and_versions() {
    let (_, grant) = grant("drafts");
    let created = create_artifact(&grant, Root::Drafts, "Untitled artifact").unwrap();
    assert!(created.draft);
    put(
        &grant,
        Root::Drafts,
        &created.slug,
        &[("index.html", "<p>x</p>")],
    );

    rename_artifact(&grant, Root::Drafts, &created.slug, "Release Tracker").unwrap();
    let published = publish_draft(&grant, &created.slug, Some("Release Tracker")).unwrap();
    assert_eq!(
        (published.slug.as_str(), published.draft),
        ("release-tracker", false)
    );
    assert_eq!(published.artifact_id, created.artifact_id);

    let saved = list_artifacts(&grant, Root::Saved).unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].title, "Release Tracker");
    assert!(list_artifacts(&grant, Root::Drafts).unwrap().is_empty());
    // An agent holding the id keeps working after the person saves the draft.
    assert_eq!(
        find_artifact(&grant, &created.artifact_id).unwrap(),
        (Root::Saved, "release-tracker".to_owned())
    );

    let opened = open_artifact(&grant, Root::Saved, "release-tracker", None, None).unwrap();
    assert_eq!(opened.versions.len(), 1);
    // The id, and so the page origin holding the page's web storage, survives saving.
    assert_eq!(opened.artifact_id, created.artifact_id);

    let temp = create_artifact(&grant, Root::Drafts, "Temp Draft").unwrap();
    discard_draft(&grant, &temp.slug).unwrap();
    discard_draft(&grant, &temp.slug).unwrap();
    assert!(list_artifacts(&grant, Root::Drafts).unwrap().is_empty());
}

#[test]
fn concurrent_creations_with_one_title_get_distinct_folders() {
    let (_, grant) = grant("create-race");
    let threads: Vec<_> = (0..6)
        .map(|_| {
            let grant = grant.clone();
            std::thread::spawn(move || {
                create_artifact(&grant, Root::Saved, "Same Title")
                    .unwrap()
                    .slug
            })
        })
        .collect();
    let mut slugs: Vec<String> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    slugs.sort();
    slugs.dedup();
    assert_eq!(slugs.len(), 6);
}

#[test]
fn list_marks_unreadable_folders_missing_and_rows_use_camel_case() {
    let (worktree, grant) = grant("list");
    let created = create_artifact(&grant, Root::Saved, "Good").unwrap();
    std::fs::create_dir_all(worktree.join("artifacts/broken")).unwrap();
    std::fs::write(worktree.join("artifacts/broken/artifact.json"), "{").unwrap();

    let rows = list_artifacts(&grant, Root::Saved).unwrap();
    let broken = rows.iter().find(|row| row.slug == "broken").unwrap();
    assert!(broken.missing && broken.artifact_id.is_none());
    assert!(artifact_row(&grant, Root::Saved, "broken").is_err());
    assert!(artifact_row(&grant, Root::Saved, &created.slug).is_ok());

    let wire =
        serde_json::to_value(rows.iter().find(|row| row.slug == created.slug).unwrap()).unwrap();
    for key in [
        "artifactId",
        "slug",
        "title",
        "entry",
        "currentVersion",
        "files",
        "folder",
        "updatedAt",
        "draft",
        "missing",
    ] {
        assert!(wire.get(key).is_some(), "{key}");
    }
}

#[test]
fn read_files_enforces_budget_count_and_paths() {
    let (_, grant) = grant("read");
    let created = create_artifact(&grant, Root::Saved, "Read").unwrap();
    put(
        &grant,
        Root::Saved,
        &created.slug,
        &[("index.html", &"a".repeat(100)), ("b.js", &"b".repeat(100))],
    );
    let both = ["index.html".to_owned(), "b.js".to_owned()];
    assert_eq!(
        read_files(&grant, Root::Saved, &created.slug, None, &both, 200)
            .unwrap()
            .len(),
        2
    );
    assert!(read_files(&grant, Root::Saved, &created.slug, None, &both, 150).is_err());
    assert!(read_files(
        &grant,
        Root::Saved,
        &created.slug,
        None,
        &["../x".to_owned()],
        200
    )
    .is_err());
    assert!(read_files(&grant, Root::Saved, &created.slug, None, &[], 200).is_err());
}
