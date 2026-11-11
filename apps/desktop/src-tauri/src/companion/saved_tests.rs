use super::*;

#[test]
fn a_saved_position_comes_back_and_a_first_run_has_none() {
    let path = scratch("roundtrip").join(FILE_NAME);
    assert_eq!(load(&path), None);
    save(&path, (-1200, 840)).unwrap();
    assert_eq!(
        load(&path),
        Some((-1200, 840)),
        "negative positions are real: a screen to the left"
    );
    save(&path, (5, 6)).unwrap();
    assert_eq!(load(&path), Some((5, 6)), "the newest save wins");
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
        " ".repeat(2048),
    ] {
        fs::write(&path, bad).unwrap();
        assert_eq!(load(&path), None);
    }
}

#[test]
fn saving_creates_the_folder_when_it_is_missing() {
    let path = scratch("nested").join("nested").join(FILE_NAME);
    save(&path, (1, 2)).unwrap();
    assert_eq!(load(&path), Some((1, 2)));
}
