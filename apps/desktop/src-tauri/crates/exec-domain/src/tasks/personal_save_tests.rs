//! Save is serialized per file and proven against the exact opened version.
use super::personal_save::{save, Expected};
use crate::fs::{read_regular_file, sha256_hex};
use std::path::Path;
use std::sync::{Arc, Barrier};
use std::time::Duration;

fn opened(folder: &Path, name: &str) -> (u64, String) {
    let read = read_regular_file(folder, Path::new(name)).unwrap();
    (read.metadata.modified_at, read.sha256.unwrap())
}

fn expect<'a>(at: u64, sha: &'a str) -> Expected<'a> {
    Expected {
        modified_at: at,
        sha256: sha,
    }
}

#[test]
fn a_same_millisecond_same_length_external_edit_is_a_conflict() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.txt");
    std::fs::write(&path, "aaaa").unwrap();
    let (at, sha) = opened(dir.path(), "a.txt");
    // Another program rewrites the same number of bytes and restores the modified time.
    std::fs::write(&path, "bbbb").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + Duration::from_millis(at))
        .unwrap();
    assert_eq!(opened(dir.path(), "a.txt").0, at);
    let refused = save(dir.path(), "a.txt", "mine", &expect(at, &sha), &|| Ok(()));
    assert_eq!(refused.unwrap_err().code, "conflict");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "bbbb");
}

#[test]
fn two_saves_of_one_version_never_both_win_and_an_old_version_cannot_overwrite_newer_text() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), "v0").unwrap();
    let (at, sha) = opened(dir.path(), "a.txt");
    let barrier = Arc::new(Barrier::new(2));
    let results: Vec<_> = std::thread::scope(|scope| {
        let handles: Vec<_> = ["first", "second"]
            .into_iter()
            .map(|text| {
                let (barrier, folder, sha) = (barrier.clone(), dir.path(), sha.clone());
                scope.spawn(move || {
                    barrier.wait();
                    save(folder, "a.txt", text, &expect(at, &sha), &|| {
                        std::thread::sleep(Duration::from_millis(150));
                        Ok(())
                    })
                    .map(|_| text)
                    .map_err(|error| error.code)
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    let winners: Vec<_> = results.iter().filter_map(|r| r.as_ref().ok()).collect();
    assert_eq!(winners.len(), 1, "{results:?}");
    let loser = results.iter().find_map(|r| r.as_ref().err()).unwrap();
    assert!(loser == "busy" || loser == "conflict", "{loser}");
    let accepted = std::fs::read_to_string(dir.path().join("a.txt")).unwrap();
    assert_eq!(&accepted, winners[0]);
    // The old version, tried again after the winner, is refused and the accepted text stays.
    let late = save(dir.path(), "a.txt", "stale", &expect(at, &sha), &|| Ok(()));
    assert_eq!(late.unwrap_err().code, "conflict");
    assert_eq!(
        std::fs::read_to_string(dir.path().join("a.txt")).unwrap(),
        accepted
    );
    assert_eq!(
        sha256_hex(accepted.as_bytes()),
        opened(dir.path(), "a.txt").1
    );
}

#[test]
fn a_failed_save_keeps_the_earlier_data_and_leaves_no_temporary_file() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), "keep").unwrap();
    let (at, sha) = opened(dir.path(), "a.txt");
    let failed = save(dir.path(), "a.txt", "new", &expect(at, &sha), &|| {
        Err(crate::reliability::ServiceError::new(
            "signed_out",
            "Sign in.",
            false,
        ))
    });
    assert_eq!(failed.unwrap_err().code, "signed_out");
    assert_eq!(
        std::fs::read_to_string(dir.path().join("a.txt")).unwrap(),
        "keep"
    );
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    // The slot is released after a failure, so the next save can run.
    assert!(save(dir.path(), "a.txt", "ok", &expect(at, &sha), &|| Ok(())).is_ok());
}

#[cfg(unix)]
#[test]
fn a_file_replaced_after_validation_is_never_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("target.txt"), "outside").unwrap();
    std::fs::write(dir.path().join("a.txt"), "inside").unwrap();
    let (at, sha) = opened(dir.path(), "a.txt");
    let swapped = save(dir.path(), "a.txt", "mine", &expect(at, &sha), &|| {
        std::fs::remove_file(dir.path().join("a.txt")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("target.txt"), dir.path().join("a.txt"))
            .unwrap();
        Ok(())
    });
    assert_eq!(swapped.unwrap_err().code, "conflict");
    assert_eq!(
        std::fs::read_to_string(outside.path().join("target.txt")).unwrap(),
        "outside"
    );
}

#[cfg(unix)]
#[test]
fn a_parent_folder_swapped_for_a_link_cannot_redirect_the_temp_file_or_the_rename() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("out")).unwrap();
    std::fs::write(dir.path().join("out/a.txt"), "inside").unwrap();
    std::fs::write(outside.path().join("a.txt"), "outside").unwrap();
    let (at, sha) = opened(dir.path(), "out/a.txt");
    let result = save(dir.path(), "out/a.txt", "mine", &expect(at, &sha), &|| {
        // A worker moves the folder away and links its name to another directory.
        std::fs::rename(dir.path().join("out"), dir.path().join("moved")).unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("out")).unwrap();
        Ok(())
    });
    // Whatever the outcome, nothing was created or replaced in the link target.
    let _ = result;
    assert_eq!(
        std::fs::read_to_string(outside.path().join("a.txt")).unwrap(),
        "outside"
    );
    assert_eq!(
        std::fs::read_dir(outside.path()).unwrap().count(),
        1,
        "no temp file outside"
    );
    assert_eq!(
        std::fs::read_dir(dir.path().join("moved")).unwrap().count(),
        1,
        "no temp left inside"
    );
}

#[test]
fn an_in_place_change_after_the_proof_is_a_conflict_and_is_not_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.txt");
    std::fs::write(&path, "aaaa").unwrap();
    let (at, sha) = opened(dir.path(), "a.txt");
    let result = save(dir.path(), "a.txt", "mine", &expect(at, &sha), &|| {
        // The same inode is rewritten in place with the same length, after the hash was taken.
        std::fs::write(&path, "bbbb").unwrap();
        Ok(())
    });
    assert_eq!(result.unwrap_err().code, "conflict");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "bbbb");
    assert_eq!(
        std::fs::read_dir(dir.path()).unwrap().count(),
        1,
        "the temp file is removed"
    );
}

#[test]
fn a_different_file_renamed_over_the_path_after_the_proof_is_never_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.txt");
    std::fs::write(&path, "original").unwrap();
    let (at, sha) = opened(dir.path(), "a.txt");
    let result = save(dir.path(), "a.txt", "mine", &expect(at, &sha), &|| {
        std::fs::write(dir.path().join("other.txt"), "other").unwrap();
        std::fs::rename(dir.path().join("other.txt"), dir.path().join("a.txt")).unwrap();
        Ok(())
    });
    assert_eq!(result.unwrap_err().code, "conflict");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "other");
}
