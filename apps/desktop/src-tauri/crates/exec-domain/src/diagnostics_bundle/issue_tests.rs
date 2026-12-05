use std::collections::HashMap;

use super::*;

fn build() -> BuildInfo {
    BuildInfo {
        app_version: "0.1.0".into(),
        commit_sha: "local-only commit".into(),
        channel: "packaged".into(),
        os: "macos".into(),
        os_version: "15.2".into(),
        arch: "local-only architecture".into(),
    }
}

#[test]
fn public_issue_url_has_only_safe_build_facts() {
    let url = Url::parse(&issue_url(&build())).unwrap();
    assert_eq!(url.scheme(), "https");
    assert_eq!(url.host_str(), Some("github.com"));
    assert_eq!(url.path(), "/exec-labs-hq/exec/issues/new");
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["title"], "Bug report");
    assert_eq!(
        query["body"],
        "### What happened\n\n\n### Environment\n- Exec 0.1.0 (packaged)\n- macOS 15.2\n"
    );
    assert_eq!(query.len(), 2);
}

#[test]
fn public_issue_url_omits_label_permissions_and_other_os_details() {
    let mut build = build();
    build.os = "linux".into();
    build.os_version = "local-only kernel version".into();
    let url = Url::parse(&issue_url(&build)).unwrap();
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert!(!query.contains_key("labels"));
    assert_eq!(
        query["body"],
        "### What happened\n\n\n### Environment\n- Exec 0.1.0 (packaged)\n"
    );
}
