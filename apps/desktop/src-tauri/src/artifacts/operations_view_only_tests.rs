//! A view-only grant (an archived personal chat) reads and opens, and every mutation is denied.
use super::{
    create_artifact, discard_draft, open_artifact, patch_artifact_file, publish_draft, read_files,
    rename_artifact, restore_version, write_artifact_files, FilePatchEdit,
};
use crate::artifacts::duplicate::duplicate_artifact;
use crate::artifacts::files::Root;
use crate::artifacts::operations_write::EditRequest;
use crate::artifacts::test_support::{files, grant};

#[test]
fn a_view_only_grant_opens_and_reads_but_denies_every_mutation() {
    let (worktree, writable) = grant("viewonly");
    let created = create_artifact(&writable, Root::Saved, "Plan").unwrap();
    let slug = created.slug;
    write_artifact_files(
        &writable,
        Root::Saved,
        &slug,
        &EditRequest {
            writes: &files(&[("index.html", "one")]),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    let before =
        std::fs::read_to_string(worktree.join("artifacts").join(&slug).join("index.html")).unwrap();
    let mut view = writable.clone();
    view.read_only = true;

    assert_eq!(
        open_artifact(&view, Root::Saved, &slug, None, None)
            .unwrap()
            .files,
        ["index.html"]
    );
    assert!(read_files(
        &view,
        Root::Saved,
        &slug,
        None,
        &["index.html".into()],
        4096
    )
    .is_ok());

    let denied = |result: Result<(), exec_domain::reliability::ServiceError>| {
        assert_eq!(result.unwrap_err().code, "read_only");
    };
    denied(create_artifact(&view, Root::Saved, "New").map(drop));
    denied(rename_artifact(&view, Root::Saved, &slug, "Renamed").map(drop));
    denied(
        write_artifact_files(
            &view,
            Root::Saved,
            &slug,
            &EditRequest {
                writes: &files(&[("index.html", "two")]),
                deletes: &[],
                summary: None,
                title: None,
            },
        )
        .map(drop),
    );
    denied(
        patch_artifact_file(
            &view,
            Root::Saved,
            &slug,
            "index.html",
            &[FilePatchEdit {
                old_text: "one".into(),
                new_text: "two".into(),
            }],
            None,
        )
        .map(drop),
    );
    denied(restore_version(&view, Root::Saved, &slug, "v1").map(drop));
    denied(publish_draft(&view, &slug, None).map(drop));
    denied(discard_draft(&view, &slug));
    denied(duplicate_artifact(&view, Root::Saved, &slug).map(drop));

    let after =
        std::fs::read_to_string(worktree.join("artifacts").join(&slug).join("index.html")).unwrap();
    assert_eq!(before, after);
    assert!(!worktree.join("artifacts").join("new").exists());
    // The same scope stays editable for an active chat.
    assert!(rename_artifact(&writable, Root::Saved, &slug, "Renamed").is_ok());
}
