use super::*;

/// A second worktree of the same repository, granted like the first.
fn sibling(fixture: &Fixture, repository: &str, thread: &str) -> Grant {
    let worktree = fixture
        .root
        .join("exec/worktrees")
        .join(repository)
        .join(thread);
    fs::create_dir_all(&worktree).unwrap();
    Grant {
        read_only: false,
        worktree,
        ..fixture.grant.clone()
    }
}

#[test]
fn sibling_worktrees_cannot_open_publish_or_discard_each_others_drafts() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Private idea", ID);
    let other = sibling(&fixture, "repo-1", "other-thread");
    assert!(project(&other, Root::Drafts, &draft).is_err());
    assert!(publish_draft(&other, &draft, ID).is_err());
    discard_draft(&other, &draft, ID).unwrap();
    assert!(project(&fixture.grant, Root::Drafts, &draft).is_ok());

    // The same title has an independent slug and identity in the other worktree.
    let (folder, other_slug) = create_folder(&other, Root::Drafts, "Private idea").unwrap();
    Fixture::manifest(&folder, OTHER, "Private idea");
    assert_eq!(other_slug, draft);
    let slug = publish_draft(&other, &other_slug, OTHER).unwrap();
    assert_eq!(
        manifest::read(&other.worktree.join("canvases").join(slug))
            .unwrap()
            .id,
        OTHER
    );
    assert!(project(&fixture.grant, Root::Drafts, &draft).is_ok());
    assert!(!fixture.worktree.join("canvases").exists());
}

#[test]
fn another_repository_never_sees_a_draft() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Private idea", ID);
    let stranger = sibling(&fixture, "repo-2", "thread");
    assert!(project(&stranger, Root::Drafts, &draft).is_err());
    discard_draft(&stranger, &draft, ID).unwrap();
    assert!(project(&fixture.grant, Root::Drafts, &draft).is_ok());
}

#[test]
fn a_worktree_exec_did_not_allocate_has_no_drafts_folder() {
    let mut fixture = Fixture::new();
    fixture.grant.worktree = fixture.root.clone();
    assert!(create_folder(&fixture.grant, Root::Drafts, "Idea").is_err());
    assert!(root(&fixture.grant, Root::Drafts, false).is_err());
    assert_eq!(
        location(&fixture.grant, Root::Drafts).unwrap_err().code,
        errors::unavailable().code
    );
}
