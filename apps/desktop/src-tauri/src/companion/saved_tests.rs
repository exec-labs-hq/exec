use super::*;

fn point(x: i32, y: i32) -> Saved {
    Saved { x, y, corner: None }
}

#[test]
fn a_saved_position_comes_back_and_a_first_run_has_none() {
    let path = scratch("roundtrip").join(FILE_NAME);
    assert_eq!(load(&path), None);
    save(&path, point(-1200, 840)).unwrap();
    assert_eq!(
        load(&path),
        Some(point(-1200, 840)),
        "negative positions are real: a screen to the left"
    );
    save(&path, point(5, 6)).unwrap();
    assert_eq!(load(&path), Some(point(5, 6)), "the newest save wins");
    assert!(
        !path.with_extension("json.tmp").exists(),
        "no staging file is left behind"
    );
}

#[test]
fn a_file_that_is_not_usable_is_ignored_not_trusted() {
    let path = scratch("unusable").join(FILE_NAME);
    for bad in [
        "not json".to_string(),
        r#"{"x":1}"#.to_string(),
        r#"{"x":1,"y":2,"z":3}"#.to_string(),
        r#"{"x":999999999,"y":0}"#.to_string(),
        r#"{"x":"a","y":0}"#.to_string(),
        r#"{"x":-2147483648,"y":0}"#.to_string(),
        r#"{"x":1,"y":2,"corner":"middle"}"#.to_string(),
        " ".repeat(2048),
    ] {
        fs::write(&path, bad).unwrap();
        assert_eq!(load(&path), None);
    }
}

#[test]
fn saving_creates_the_folder_when_it_is_missing() {
    let path = scratch("nested").join("nested").join(FILE_NAME);
    save(&path, point(1, 2)).unwrap();
    assert_eq!(load(&path), Some(point(1, 2)));
}

#[test]
fn old_files_can_migrate_and_new_files_restore_every_explicit_corner() {
    let path = scratch("corners").join(FILE_NAME);
    fs::write(&path, r#"{"x":123,"y":456}"#).unwrap();
    assert_eq!(load(&path), Some(point(123, 456)));
    for corner in [
        Corner::TopLeft,
        Corner::TopRight,
        Corner::BottomLeft,
        Corner::BottomRight,
    ] {
        let saved = Saved {
            x: -1500,
            y: 300,
            corner: Some(corner),
        };
        save(&path, saved).unwrap();
        assert_eq!(load(&path), Some(saved));
    }
}

#[cfg(unix)]
#[test]
fn saved_file_uses_owner_only_permissions_even_when_replacing_existing_file() {
    use std::os::unix::fs::PermissionsExt;
    let path = scratch("permissions").join(FILE_NAME);
    fs::write(&path, r#"{"x":1,"y":2}"#).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();

    save(&path, point(3, 4)).unwrap();

    let mode = fs::symlink_metadata(&path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
}

#[cfg(unix)]
#[test]
fn load_refuses_a_symlink() {
    let dir = scratch("symlink-load");
    let target = dir.join("real.json");
    let link = dir.join(FILE_NAME);
    fs::write(&target, r#"{"x":10,"y":20}"#).unwrap();
    std::os::unix::fs::symlink(&target, &link).unwrap();

    assert_eq!(load(&link), None);
}

#[cfg(unix)]
#[test]
fn save_refuses_symlinked_staging_file_and_cleans_it_up_on_error() {
    let dir = scratch("symlink-staging");
    let path = dir.join(FILE_NAME);
    let victim = dir.join("victim.txt");
    let staging = path.with_extension("json.tmp");
    fs::write(&victim, "keep").unwrap();
    std::os::unix::fs::symlink(&victim, &staging).unwrap();

    assert!(save(&path, point(7, 8)).is_err());
    assert_eq!(fs::read_to_string(&victim).unwrap(), "keep");
    assert!(fs::symlink_metadata(&staging).is_err());
}

#[test]
fn save_removes_staging_file_when_write_or_sync_fails() {
    let path = scratch("write-error").join(FILE_NAME);
    let staging = path.with_extension("json.tmp");
    let err = save_with(&path, point(9, 10), |file, bytes| {
        file.write_all(bytes)?;
        assert!(staging.exists());
        Err(io::Error::other("simulated sync error"))
    })
    .unwrap_err();

    assert_eq!(err.kind(), io::ErrorKind::Other);
    assert!(!staging.exists());
    assert!(!path.exists());
}
