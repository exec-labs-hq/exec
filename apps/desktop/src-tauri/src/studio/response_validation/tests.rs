use serde_json::json;

use super::*;

fn opened() -> Value {
    json!({"projectId":"cp_test","title":"Canvas","update":"AAA=",
        "history":{"revision":0,"canUndo":false,"canRedo":false,"undoLabel":null,"redoLabel":null},
        "conflict":{"externalChangedFiles":[],"mergeConflicts":[]}})
}

#[test]
fn open_preserves_initial_history_and_both_initial_conflict_kinds() {
    let mut value = opened();
    value["history"] =
        json!({"revision":1,"canUndo":true,"canRedo":false,"undoLabel":"Move","redoLabel":null});
    value["conflict"] = json!({"externalChangedFiles":["canvas.json"],
        "mergeConflicts":[{"pageId":"page-1","file":"pages/001-home.jsonl"}]});
    assert!(open(&value, "cp_test").is_ok());
    assert!(open(&value, "cp_other").is_err());
}

#[test]
fn malformed_open_history_cannot_enter_the_replica() {
    for history in [
        json!({}),
        json!({"revision":-1,"canUndo":false,"canRedo":false,"undoLabel":null,"redoLabel":null}),
        json!({"revision":0.5,"canUndo":false,"canRedo":false,"undoLabel":null,"redoLabel":null}),
        json!({"revision":9_007_199_254_740_992_u64,"canUndo":false,"canRedo":false,"undoLabel":null,"redoLabel":null}),
        json!({"revision":0,"canUndo":"false","canRedo":false,"undoLabel":null,"redoLabel":null}),
        json!({"revision":0,"canUndo":false,"canRedo":false,"undoLabel":{},"redoLabel":null}),
        json!({"revision":0,"canUndo":false,"canRedo":false,"undoLabel":null,"redoLabel":null,"path":"/private"}),
    ] {
        let mut value = opened();
        value["history"] = history;
        assert!(
            open(&value, "cp_test").is_err(),
            "malformed history was admitted: {}",
            value["history"]
        );
    }
}

#[test]
fn malformed_open_conflict_cannot_hide_an_initial_file_conflict() {
    for conflict in [
        json!({}),
        json!({"externalChangedFiles":null,"mergeConflicts":[]}),
        json!({"externalChangedFiles":["../canvas.json"],"mergeConflicts":[]}),
        json!({"externalChangedFiles":[],"mergeConflicts":[{"pageId":"page-1"}]}),
        json!({"externalChangedFiles":[],"mergeConflicts":[{"pageId":"","file":"pages/001-home.jsonl"}]}),
        json!({"externalChangedFiles":[],"mergeConflicts":[{"pageId":"page-1","file":"/private/page.jsonl"}]}),
    ] {
        let mut value = opened();
        value["conflict"] = conflict;
        assert!(
            open(&value, "cp_test").is_err(),
            "malformed conflict was admitted: {}",
            value["conflict"]
        );
    }
}

#[test]
fn an_open_response_cannot_publish_an_extra_native_path() {
    let mut value = opened();
    value["projectDir"] = json!("/private");
    assert!(open(&value, "cp_test").is_err());
}

#[test]
fn sync_and_person_undo_require_exact_history_result_shapes() {
    let history = opened()["history"].clone();
    assert!(history_result(&json!({"history":history}), false).is_ok());
    assert!(history_result(
        &json!({"history":history,"label":"Move","update":"AAA="}),
        true
    )
    .is_ok());
    assert!(history_result(&json!({"history":history,"label":"Move"}), false).is_err());
    assert!(history_result(
        &json!({"history":history,"label":null,"update":"AAA="}),
        true
    )
    .is_err());
    assert!(history_result(&json!({"history":{}}), false).is_err());
}

#[test]
fn maximum_javascript_safe_revision_is_preserved() {
    let mut value = opened();
    value["history"]["revision"] = json!(9_007_199_254_740_991_u64);
    assert!(open(&value, "cp_test").is_ok());
}

#[test]
fn person_history_requires_authoritative_update_but_push_stays_history_only() {
    let history = opened()["history"].clone();
    assert!(history_result(&json!({"history":history}), true).is_err());
    assert!(history_result(&json!({"history":history,"update":"AAA="}), true).is_ok());
    assert!(history_result(&json!({"history":history,"update":null}), true).is_err());
    assert!(history_result(&json!({"history":history,"update":"AAA="}), false).is_err());
    assert!(history_result(
        &json!({"history":history,"update":"AAA=","path":"/private"}),
        true
    )
    .is_err());
}

#[test]
fn project_edit_requires_exact_authoritative_result_and_optional_created_id() {
    let history = opened()["history"].clone();
    assert!(project_edit(&json!({"history":history,"update":"AAA="})).is_ok());
    assert!(project_edit(&json!({"history":history,"update":"AAA=","id":"page-2"})).is_ok());
    assert!(project_edit(&json!({"history":history})).is_err());
    assert!(project_edit(&json!({"update":"AAA="})).is_err());
    assert!(project_edit(&json!({"history":history,"update":null})).is_err());
    assert!(project_edit(&json!({"history":history,"update":"AAA=","id":""})).is_err());
    assert!(project_edit(&json!({"history":history,"update":"AAA=","path":"/private"})).is_err());
}
