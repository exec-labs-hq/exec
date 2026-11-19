use super::{
    advanced::{
        merge_method, reaction_collection, validate_request, validate_reviewers,
        PullRequestAdvancedAction,
    },
    checks::{excerpt, validate_run},
};
use serde_json::json;

#[test]
fn advanced_controls_validate_enum_values_and_reviewers() {
    for request in [
        json!({"kind":"rerunChecks","number":1,"runId":0,"failedOnly":true}),
        json!({"kind":"fileViewed","number":1,"path":"../outside","viewed":true}),
        json!({"kind":"autoMerge","number":1,"method":"--admin","headOid":"a".repeat(40),"enabled":true}),
    ] {
        let request: PullRequestAdvancedAction = serde_json::from_value(request).unwrap();
        assert!(validate_request(&request).is_err());
    }
    assert_eq!(merge_method("squash").unwrap(), "SQUASH");
    assert!(merge_method("--admin").is_err());
    assert!(validate_reviewers(&["reviewer-one".into()], &[]).is_ok());
    assert!(validate_reviewers(&["reviewer".into()], &["other".into()]).is_err());
    for user in ["", "--admin", "../team", "a/b", "trailing-"] {
        assert!(validate_reviewers(&[user.into()], &[]).is_err());
    }
    assert_eq!(
        reaction_collection("reviewComment", "+1", 12).unwrap(),
        "pulls"
    );
    assert!(reaction_collection("issueComment", "bad", 12).is_err());
    assert!(reaction_collection("../../", "heart", 12).is_err());
    assert!(reaction_collection("issueComment", "heart", 0).is_err());
    assert!(serde_json::from_value::<PullRequestAdvancedAction>(
        json!({"kind":"draft","number":2,"args":["--admin"]})
    )
    .is_err());
}

#[test]
fn checks_are_scoped_to_repository_and_current_pr_revision() {
    let pr = json!({"headRefOid":"abc"});
    let run = json!({"head_sha":"abc","repository":{"full_name":"owner/repo"}});
    assert!(validate_run(&pr, &run, "owner/repo").is_ok());
    assert!(validate_run(&pr, &run, "foreign/repo").is_err());
    assert!(validate_run(&json!({"headRefOid":"new"}), &run, "owner/repo").is_err());
    assert!(validate_run(&json!({}), &json!({}), "owner/repo").is_err());
}

#[test]
fn log_excerpts_bound_unicode_lines_and_remove_terminal_controls() {
    assert_eq!(
        excerpt("\u{1b}[31mfailed\u{1b}[0m\0\n"),
        ("failed\n".into(), false)
    );
    let (text, truncated) = excerpt(&"🎨".repeat(9000));
    assert!(truncated);
    assert!(text.len() <= 32_000);
    let (text, truncated) = excerpt(&"line\n".repeat(500));
    assert!(truncated);
    assert_eq!(text.lines().count(), 400);
    let numbered = (0..500)
        .map(|line| format!("line {line}\n"))
        .collect::<String>();
    let (text, truncated) = excerpt(&numbered);
    assert!(truncated);
    assert!(
        text.ends_with("line 499\n"),
        "the diagnostic tail must include the final failure"
    );
}
