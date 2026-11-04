//! Discovery bounds, slug identity and duplicate-id handling for manifest resources.
use super::personal_manifest_tests::{artifact, canvas, inventory_value, ART, CANVAS};
use super::personal_receipt_tests::fixture;
use serde_json::Value;

fn ids(f: &super::personal_receipt_tests::Fixture) -> Vec<String> {
    let value: Value = inventory_value(f);
    value
        .as_array()
        .into_iter()
        .flatten()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn invalid_early_directories_do_not_hide_a_valid_later_artifact() {
    let f = fixture();
    for index in 0..8 {
        std::fs::create_dir_all(f.folder.join(format!("artifacts/a{index}"))).unwrap();
    }
    artifact(&f, "artifacts", "zz-valid", ART, 1);
    assert_eq!(ids(&f), vec![ART.to_string()]);
}

#[test]
fn invalid_early_canvas_directories_do_not_hide_a_valid_later_canvas() {
    let f = fixture();
    for index in 0..8 {
        std::fs::create_dir_all(f.folder.join(format!("canvases/a{index}"))).unwrap();
    }
    canvas(&f, "zz-valid", CANVAS);
    assert_eq!(ids(&f), vec![CANVAS.to_string()]);
}

#[test]
fn artifact_manifest_slug_must_equal_its_directory() {
    let f = fixture();
    artifact(&f, "artifacts", "plan", ART, 1);
    let path = f.folder.join("artifacts/plan/artifact.json");
    let mut value: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    value["slug"] = "other".into();
    std::fs::write(&path, value.to_string()).unwrap();
    assert!(ids(&f).is_empty());
}

#[test]
fn duplicate_ids_within_one_root_fail_closed() {
    let f = fixture();
    artifact(&f, "artifacts", "one", ART, 1);
    artifact(&f, "artifacts", "two", ART, 1);
    assert!(ids(&f).is_empty());
}

#[test]
fn duplicate_after_the_visible_limit_cannot_shadow_an_earlier_resource() {
    let f = fixture();
    artifact(&f, "artifacts", "a0", ART, 1);
    for index in 1..8 {
        artifact(
            &f,
            "artifacts",
            &format!("a{index}"),
            &format!("art_a{index}"),
            1,
        );
    }
    artifact(&f, "artifacts", "zz-copy", ART, 1);
    assert!(!ids(&f).contains(&ART.to_string()));
}

#[test]
fn the_same_id_as_draft_and_saved_is_one_logical_resource() {
    let f = fixture();
    artifact(&f, "artifacts", "plan", ART, 1);
    artifact(&f, ".exec/.drafts/artifacts", "plan", ART, 2);
    assert_eq!(ids(&f), vec![ART.to_string()]);
    let inventory = inventory_value(&f);
    assert_eq!(
        inventory[0]["state"], "draft",
        "unsaved work must remain discoverable"
    );
    assert_eq!(inventory[0]["version"], "v2");
}
