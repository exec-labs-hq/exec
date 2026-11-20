//! Owning tests for the pure parts of discovery and the daemon listing parser. The scan itself is covered by the
//! existing `commands::projects::list` owner tests; these cover the new narrowing/bounds on disposable
//! data. No AppHandle, network or user data. New behavior: no historical RED claimed.
use serde_json::json;

use super::{folder, pages, MAX_CANVASES};
use crate::studio::{files::Root, mcp::authority_call::parse_listing};

#[test]
fn pages_expose_engine_ids_and_names_only() {
    let entry =
        json!({"pages": [{"id": "0:1", "name": "Screens", "file": "pages/001-screens.jsonl"}]});
    assert_eq!(pages(&entry), json!([{"id": "0:1", "name": "Screens"}]));
    assert_eq!(pages(&json!({})), json!([]));
}

#[test]
fn the_folder_is_the_saved_canvas_folder_in_its_worktree() {
    assert_eq!(
        folder(&json!({"slug": "landing-page"}), Root::Saved),
        json!("canvases/landing-page")
    );
    assert_eq!(folder(&json!({}), Root::Saved), json!(null));
}

#[test]
fn the_aggregate_cap_matches_the_contract() {
    assert_eq!(MAX_CANVASES, 200);
}

#[test]
fn the_listing_parser_accepts_exact_shapes_and_refuses_everything_else() {
    let good = json!({"worktrees": [{"thread_id": "t1", "worktree_path": "/tmp/w", "roots": ["/tmp/w"]}], "account_epoch": 1});
    assert_eq!(parse_listing(good.clone()).unwrap().worktrees.len(), 1);
    let mut extra = good.clone();
    extra["user_id"] = json!("u");
    assert!(parse_listing(extra).is_err());
    let mut item_extra = good.clone();
    item_extra["worktrees"][0]["path"] = json!("/etc");
    assert!(parse_listing(item_extra).is_err());
    let mut zero = good.clone();
    zero["account_epoch"] = json!(0);
    assert!(parse_listing(zero).is_err());
    let mut no_roots = good.clone();
    no_roots["worktrees"][0]["roots"] = json!([]);
    assert!(parse_listing(no_roots).is_err());
    let many = json!({"worktrees": (0..201).map(|i| json!({"thread_id": format!("t{i}"), "worktree_path": "/w", "roots": ["/w"]})).collect::<Vec<_>>(), "account_epoch": 1});
    assert!(parse_listing(many).is_err());
    assert!(parse_listing(json!({"worktrees": [], "account_epoch": 1}))
        .unwrap()
        .worktrees
        .is_empty());
}
