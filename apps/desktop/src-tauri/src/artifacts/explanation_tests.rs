//! Explanations on the Artifact subsystem: the kind is stored, the lesson is validated before
//! it becomes a version, and plain artifacts are left exactly as they were.
use exec_domain::manifests::artifact::ArtifactKind;

use super::duplicate::duplicate_artifact;
use super::files::{ArtifactGrant, Root};
use super::manifest::read_manifest;
use super::operations::{
    create_artifact, create_artifact_of_kind, open_artifact, patch_artifact_file,
    write_artifact_files, FilePatchEdit,
};
use super::operations_write::EditRequest;
use super::test_support::{files, grant};

const BOARD: &str = r#"{"schema":1,"steps":[{"id":"s1","say":"Hello.","anchor":{"type":"board"},"ops":[{"op":"line","from":[0.1,0.1],"to":[0.5,0.5]}]}]}"#;
const BROKEN_BOARD: &str = r#"{"schema":1,"steps":[{"id":"s1","say":"Hello.","anchor":{"type":"board"},"ops":[{"op":"line","from":[0.1,0.1],"to":[9.0,0.5]}]}]}"#;

fn explanation(name: &str) -> (std::path::PathBuf, ArtifactGrant, String) {
    let (worktree, grant) = grant(name);
    let slug = create_artifact_of_kind(&grant, Root::Saved, "Lesson", ArtifactKind::Explanation)
        .unwrap()
        .slug;
    (worktree, grant, slug)
}

fn write(
    grant: &ArtifactGrant,
    slug: &str,
    pairs: &[(&str, &str)],
) -> Result<(), exec_domain::reliability::ServiceError> {
    write_artifact_files(
        grant,
        Root::Saved,
        slug,
        &EditRequest {
            writes: &files(pairs),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .map(|_| ())
}

fn version_count(grant: &ArtifactGrant, slug: &str) -> u32 {
    open_artifact(grant, Root::Saved, slug, None, None)
        .unwrap()
        .current_version
}

#[test]
fn the_kind_is_stored_and_reported_only_for_an_explanation() {
    let (worktree, grant, slug) = explanation("kind");
    let manifest = read_manifest(&worktree.join("artifacts").join(&slug)).unwrap();
    assert_eq!(manifest.kind, ArtifactKind::Explanation);
    let opened = open_artifact(&grant, Root::Saved, &slug, None, None).unwrap();
    assert_eq!(opened.kind, ArtifactKind::Explanation);
    assert_eq!(
        serde_json::to_value(&opened).unwrap()["kind"],
        "explanation"
    );

    // A plain artifact keeps its exact wire shape: no `kind` key at all.
    let plain = create_artifact(&grant, Root::Saved, "Page").unwrap().slug;
    let plain_open = open_artifact(&grant, Root::Saved, &plain, None, None).unwrap();
    assert_eq!(plain_open.kind, ArtifactKind::Artifact);
    assert!(serde_json::to_value(&plain_open)
        .unwrap()
        .get("kind")
        .is_none());
}

#[test]
fn a_valid_lesson_becomes_a_version() {
    let (_, grant, slug) = explanation("valid");
    write(&grant, &slug, &[("board.json", BOARD)]).unwrap();
    assert_eq!(version_count(&grant, &slug), 1);
}

#[test]
fn an_invalid_lesson_is_refused_and_leaves_no_trace() {
    let (worktree, grant, slug) = explanation("invalid");
    write(&grant, &slug, &[("board.json", BOARD)]).unwrap();
    // The bad board travels with a good file in the same request: neither may land.
    let error = write(
        &grant,
        &slug,
        &[("board.json", BROKEN_BOARD), ("index.html", "<p>x</p>")],
    )
    .unwrap_err();
    assert_eq!(error.code, "invalid_arguments");
    assert_eq!(version_count(&grant, &slug), 1);
    let opened = open_artifact(&grant, Root::Saved, &slug, None, None).unwrap();
    assert_eq!(opened.files, ["board.json"]);
    let live = std::fs::read_to_string(worktree.join("artifacts").join(&slug).join("board.json"));
    assert_eq!(live.unwrap(), BOARD);
}

#[test]
fn a_patch_that_breaks_the_lesson_is_refused() {
    let (_, grant, slug) = explanation("patch");
    write(&grant, &slug, &[("board.json", BOARD)]).unwrap();
    let edits = [FilePatchEdit {
        old_text: "[0.5,0.5]".to_owned(),
        new_text: "[9.0,0.5]".to_owned(),
    }];
    let error =
        patch_artifact_file(&grant, Root::Saved, &slug, "board.json", &edits, None).unwrap_err();
    assert_eq!(error.code, "invalid_arguments");
    assert_eq!(version_count(&grant, &slug), 1);
}

#[test]
fn other_files_of_an_explanation_are_not_checked() {
    let (_, grant, slug) = explanation("other-files");
    write(
        &grant,
        &slug,
        &[("board.json", BOARD), ("notes.txt", "free text")],
    )
    .unwrap();
    assert_eq!(version_count(&grant, &slug), 1);
}

#[test]
fn a_plain_artifact_may_hold_any_board_json() {
    // Regression guard: validation belongs to explanations only.
    let (_, grant) = grant("plain");
    let slug = create_artifact(&grant, Root::Saved, "Page").unwrap().slug;
    write(&grant, &slug, &[("board.json", "not a lesson at all")]).unwrap();
    assert_eq!(version_count(&grant, &slug), 1);
}

#[test]
fn a_copy_of_an_explanation_is_still_an_explanation() {
    let (_, grant, slug) = explanation("copy");
    write(&grant, &slug, &[("board.json", BOARD)]).unwrap();
    let copy = duplicate_artifact(&grant, Root::Saved, &slug).unwrap();
    let opened = open_artifact(&grant, Root::Drafts, &copy.slug, None, None).unwrap();
    assert_eq!(opened.kind, ArtifactKind::Explanation);
    assert_eq!(opened.files, ["board.json"]);
    // The copy is held to the same rule as the original.
    let broken = write_artifact_files(
        &grant,
        Root::Drafts,
        &copy.slug,
        &EditRequest {
            writes: &files(&[("board.json", BROKEN_BOARD)]),
            deletes: &[],
            summary: None,
            title: None,
        },
    );
    assert!(broken.is_err());
}

#[test]
fn an_empty_explanation_copies_to_an_empty_explanation() {
    let (_, grant, slug) = explanation("copy-empty");
    let copy = duplicate_artifact(&grant, Root::Saved, &slug).unwrap();
    let opened = open_artifact(&grant, Root::Drafts, &copy.slug, None, None).unwrap();
    assert_eq!(opened.kind, ArtifactKind::Explanation);
}
