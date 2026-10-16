//! Read-only opening and damaged-history behavior.
use super::*;

#[test]
fn opening_is_read_only_and_a_damaged_log_degrades_instead_of_bricking() {
    let (worktree, grant, slug) = make("readonly");
    put(&grant, &slug, &[("index.html", "one")]).unwrap();

    std::fs::remove_dir_all(worktree.join(".exec")).unwrap();
    let opened = open_artifact(&grant, Root::Saved, &slug, None, None).unwrap();
    assert!(opened.versions.is_empty());
    assert!(
        !worktree.join(".exec").exists(),
        "open must not create wiring or ignore rules"
    );
    assert!(open_artifact(&grant, Root::Saved, &slug, None, Some("v1")).is_err());

    // Damaged history: viewing still works; writing refuses rather than silently dropping history.
    put_wiring(&worktree, &slug, "versions.json", "{not json");
    assert!(open_artifact(&grant, Root::Saved, &slug, None, None)
        .unwrap()
        .versions
        .is_empty());
    assert!(put(&grant, &slug, &[("index.html", "two")]).is_err());
}

fn put_wiring(worktree: &Path, slug: &str, name: &str, body: &str) {
    let dir = worktree.join(".exec/artifacts").join(slug);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(name), body).unwrap();
}
