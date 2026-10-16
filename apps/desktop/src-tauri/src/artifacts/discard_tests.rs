//! Empty-close requests must not delete work committed after the dialog was opened.
use super::*;
use crate::artifacts::files::content_dir;
use crate::artifacts::operations::{create_artifact, list_artifacts, write_artifact_files};
use crate::artifacts::operations_write::EditRequest;
use crate::artifacts::test_support::{files, grant};

fn write(grant: &ArtifactGrant, slug: &str) {
    write_artifact_files(
        grant,
        Root::Drafts,
        slug,
        &EditRequest {
            writes: &files(&[("index.html", "committed")]),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
}

#[test]
fn stale_empty_close_preserves_content_written_while_the_dialog_was_open() {
    let (_, grant) = grant("stale-empty-close");
    let draft = create_artifact(&grant, Root::Drafts, "Keep my work").unwrap();
    assert_eq!(
        list_artifacts(&grant, Root::Drafts).unwrap()[0].current_version,
        0
    );
    write(&grant, &draft.slug);
    let content = content_dir(&grant, Root::Drafts, &draft.slug).unwrap();
    let result = discard_empty_draft(&grant, &draft.slug);
    assert!(
        content.join("index.html").is_file(),
        "empty-close deleted newly committed content"
    );
    assert!(
        result.is_err(),
        "the tab must remain open when its content changed"
    );
    discard_draft(&grant, &draft.slug).unwrap();
}

#[test]
fn stale_manifest_and_uncertain_history_prevent_empty_discard() {
    for missing_log in [false, true] {
        let (_, grant) = grant("uncertain-empty-close");
        let draft = create_artifact(&grant, Root::Drafts, "Uncertain").unwrap();
        let content = content_dir(&grant, Root::Drafts, &draft.slug).unwrap();
        let initial = read_manifest(&content).unwrap();
        write(&grant, &draft.slug);
        write_manifest(&content, &initial).unwrap();
        assert!(discard_empty_draft(&grant, &draft.slug).is_err());
        let wiring = wiring_root(&grant, Root::Drafts, &draft.slug, false).unwrap();
        let log = wiring.join(crate::artifacts::manifest::VERSIONS_FILE);
        if missing_log {
            std::fs::remove_file(log).unwrap();
        } else {
            std::fs::write(log, "corrupt history").unwrap();
        }
        assert!(discard_empty_draft(&grant, &draft.slug).is_err());
        assert!(content.join("index.html").is_file());
        discard_draft(&grant, &draft.slug).unwrap();
    }
}

#[test]
fn conditional_discard_removes_a_draft_that_is_still_empty() {
    let (_, grant) = grant("truly-empty-close");
    let draft = create_artifact(&grant, Root::Drafts, "Empty").unwrap();
    let content = content_dir(&grant, Root::Drafts, &draft.slug).unwrap();
    discard_empty_draft(&grant, &draft.slug).unwrap();
    assert!(!content.exists());
}

#[test]
fn manifest_files_prevent_empty_discard_even_at_version_zero() {
    let (_, grant) = grant("unversioned-content-close");
    let draft = create_artifact(&grant, Root::Drafts, "Unversioned").unwrap();
    let content = content_dir(&grant, Root::Drafts, &draft.slug).unwrap();
    let mut manifest = read_manifest(&content).unwrap();
    manifest.files = vec!["index.html".to_owned()];
    write_manifest(&content, &manifest).unwrap();
    std::fs::write(content.join("index.html"), "keep").unwrap();
    let result = discard_empty_draft(&grant, &draft.slug);
    assert!(content.join("index.html").is_file());
    assert!(result.is_err());
    discard_draft(&grant, &draft.slug).unwrap();
}
