use super::*;

fn repo(provider: Provider) -> ProviderRepository {
    identity::parse_remote(
        match provider {
            Provider::Github => "https://github.com/team/repo.git",
            Provider::Gitlab => "https://gitlab.com/team/repo.git",
            Provider::Bitbucket => "https://bitbucket.org/team/repo.git",
            Provider::AzureDevops => "https://dev.azure.com/team/Project/_git/repo",
            Provider::Gitea => "https://codeberg.org/team/repo.git",
        },
        None,
    )
    .unwrap()
}
fn providers() -> [Provider; 5] {
    [
        Provider::Github,
        Provider::Gitlab,
        Provider::Bitbucket,
        Provider::AzureDevops,
        Provider::Gitea,
    ]
}
fn key(repo: &ProviderRepository) -> String {
    format!(
        "{}|{}|{}",
        repo.provider.name(),
        repo.web_base,
        repo.repository_label()
    )
}
fn cursor(repo: &ProviderRepository) -> Cursor {
    Cursor::read(None, &key(repo)).unwrap()
}
fn row(repo: &ProviderRepository, number: u64) -> Value {
    let base = &repo.web_base;
    match repo.provider {
        Provider::Github => {
            json!({"number":number,"title":"Open change","state":"OPEN","isDraft":true,"headRefName":"other/branch","baseRefName":"main","url":format!("{base}/pull/{number}")})
        }
        Provider::Gitlab => {
            json!({"iid":number,"title":"Open change","state":"opened","draft":true,"source_branch":"other/branch","target_branch":"main","web_url":format!("{base}/-/merge_requests/{number}")})
        }
        Provider::Bitbucket => {
            json!({"id":number,"title":"Open change","state":"OPEN","draft":true,"source":{"branch":{"name":"other/branch"}},"destination":{"branch":{"name":"main"},"repository":{"full_name":"team/repo"}},"links":{"html":{"href":format!("{base}/pull-requests/{number}")}}})
        }
        Provider::AzureDevops => {
            json!({"pullRequestId":number,"title":"Open change","status":"active","isDraft":true,"sourceRefName":"refs/heads/other/branch","targetRefName":"refs/heads/main","repository":{"name":"repo","id":"repo-id","project":{"name":"Project"}}})
        }
        Provider::Gitea => {
            json!({"number":number,"title":"Open change","state":"open","draft":true,"head":{"ref":"other/branch"},"base":{"ref":"main","repo":{"full_name":"team/repo"}},"html_url":format!("{base}/pulls/{number}")})
        }
    }
}
fn response(repo: &ProviderRepository, rows: Vec<Value>, more: bool) -> Value {
    match repo.provider {
        Provider::Github => {
            json!({"nodes":rows,"pageInfo":{"hasNextPage":more,"endCursor":if more {Some("github-cursor-2")} else {None}}})
        }
        Provider::Bitbucket => {
            if more {
                json!({"values":rows,"page":1,"next":format!("{}pullrequests?page=2",repo.api_base)})
            } else {
                json!({"values":rows})
            }
        }
        Provider::AzureDevops => json!({"value":rows}),
        _ => json!(rows),
    }
}
fn fails(repo: &ProviderRepository, rows: Vec<Value>) -> bool {
    page(repo, &response(repo, rows, false), cursor(repo)).is_err()
}

#[test]
fn normalizes_all_provider_schemas_without_current_branch_filter() {
    for provider in providers() {
        let repo = repo(provider);
        let raw = response(&repo, vec![row(&repo, 7)], false);
        let result = page(&repo, &raw, cursor(&repo)).unwrap();
        let item = &result["items"][0];
        assert_eq!(item["number"], 7);
        assert_eq!(item["title"], "Open change");
        assert_eq!(item["state"], "OPEN");
        assert_eq!(item["isDraft"], true);
        assert_eq!(item["headRefName"], "other/branch");
        assert_eq!(item["baseRefName"], "main");
        assert!(item["url"].as_str().unwrap().starts_with(&repo.web_base));
    }
}

#[tokio::test]
async fn rest_pages_are_read_only_and_advance_all_repository_queries() {
    for provider in providers().into_iter().filter(|p| *p != Provider::Github) {
        let repo = repo(provider);
        let first = response(&repo, vec![row(&repo, 7)], true);
        let client = Client::fixture(vec![first, response(&repo, vec![], false)]);
        let first = rest_page(&client, &repo, cursor(&repo)).await.unwrap();
        assert_eq!(first["pageInfo"]["hasNextPage"], true);
        let next = Cursor::read(first["pageInfo"]["endCursor"].as_str(), &key(&repo)).unwrap();
        let second = rest_page(&client, &repo, next).await.unwrap();
        assert_eq!(second["pageInfo"]["hasNextPage"], false);
        let requests = client.requests();
        assert_eq!(requests.len(), 2);
        assert!(requests
            .iter()
            .all(|r| r.method == "GET" && r.body.is_none()));
        assert!(!requests[0].endpoint.contains("source_branch"));
        assert!(!requests[0].endpoint.contains("sourceRefName"));
        let url =
            url::Url::parse(&format!("https://example.test/{}", requests[1].endpoint)).unwrap();
        let pairs = url
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        if provider == Provider::AzureDevops {
            assert_eq!(pairs["$skip"], "1");
            assert_eq!(pairs["$top"], "30");
        } else {
            assert_eq!(pairs["page"], "2");
        }
        if provider == Provider::Gitlab {
            assert_eq!(pairs["scope"], "all");
        }
    }
}

#[test]
fn cursors_are_repository_bound_and_bounded() {
    let repo = repo(Provider::Gitlab);
    let value = cursor(&repo).encode().unwrap();
    assert!(Cursor::read(Some(&value), "another repository").is_err());
    assert!(Cursor::read(Some("https://attacker.test/page"), &key(&repo)).is_err());
    assert!(Cursor::read(Some(&"a".repeat(16_385)), &key(&repo)).is_err());
    let mut invalid = cursor(&repo);
    invalid.page = 1_001;
    assert!(Cursor::read(Some(&invalid.encode().unwrap()), &key(&repo)).is_err());
    let mut invalid = cursor(&repo);
    invalid.offset = 30_001;
    assert!(Cursor::read(Some(&invalid.encode().unwrap()), &key(&repo)).is_err());
    let unknown = json!({"cursor":null,"url":"https://elsewhere"});
    assert!(serde_json::from_value::<PullRequestListRequest>(unknown).is_err());
}

#[test]
fn rejects_duplicate_closed_oversized_and_foreign_rows() {
    for provider in providers() {
        let repo = repo(provider);
        assert!(fails(&repo, vec![row(&repo, 7), row(&repo, 7)]));
        let mut closed = row(&repo, 7);
        closed[if provider == Provider::AzureDevops {
            "status"
        } else {
            "state"
        }] = json!("closed");
        assert!(fails(&repo, vec![closed]));
        let mut wrong_state = row(&repo, 7);
        wrong_state[if provider == Provider::AzureDevops {
            "status"
        } else {
            "state"
        }] = json!(
            if provider == Provider::Github || provider == Provider::Bitbucket {
                "active"
            } else {
                "OPEN"
            }
        );
        assert!(fails(&repo, vec![wrong_state]));
        assert!(fails(&repo, (1..=31).map(|n| row(&repo, n)).collect()));
        let mut foreign = row(&repo, 7);
        match provider {
            Provider::Github => foreign["url"] = json!("https://github.com/other/repo/pull/7"),
            Provider::Gitlab => {
                foreign["web_url"] = json!("https://gitlab.com/other/repo/-/merge_requests/7")
            }
            Provider::Bitbucket => {
                foreign["destination"]["repository"]["full_name"] = json!("other/repo")
            }
            Provider::AzureDevops => foreign["repository"]["project"]["name"] = json!("Other"),
            Provider::Gitea => foreign["base"]["repo"]["full_name"] = json!("other/repo"),
        }
        assert!(fails(&repo, vec![foreign]));
    }
}

#[test]
fn continuations_cannot_escape_repeat_or_hide_provider_page_caps() {
    let github = repo(Provider::Github);
    let first = page(
        &github,
        &response(&github, vec![row(&github, 1)], true),
        cursor(&github),
    )
    .unwrap();
    let next = Cursor::read(first["pageInfo"]["endCursor"].as_str(), &key(&github)).unwrap();
    assert_eq!(next.after.as_deref(), Some("github-cursor-2"));
    assert!(page(
        &github,
        &response(&github, vec![row(&github, 2)], true),
        next
    )
    .is_err());
    let bb = repo(Provider::Bitbucket);
    for next in [
        "https://attacker.test/page",
        "https://api.bitbucket.org/2.0/repositories/other/repo/pullrequests?page=2",
        "https://api.bitbucket.org/2.0/repositories/team/repo/pullrequests?page=1",
    ] {
        let raw = json!({"values":[row(&bb,1)],"next":next});
        assert!(page(&bb, &raw, cursor(&bb)).is_err());
    }
    let gl = repo(Provider::Gitlab);
    let raw = response(&gl, vec![row(&gl, 1)], false);
    let first = page(&gl, &raw, cursor(&gl)).unwrap();
    assert_eq!(first["pageInfo"]["hasNextPage"], true);
    let next = Cursor::read(first["pageInfo"]["endCursor"].as_str(), &key(&gl)).unwrap();
    assert!(page(&gl, &raw, next).is_err());
    let mut last = cursor(&gl);
    last.page = 1_000;
    assert_eq!(
        page(&gl, &raw, last).unwrap_err().code,
        "provider_list_limit"
    );
}

#[tokio::test]
async fn read_authentication_failures_propagate_without_mutations() {
    let repo = repo(Provider::Gitea);
    let error = ServiceError::new(
        "provider_auth_required",
        "Connect this hosting account.",
        false,
    );
    let client = Client::fixture_results(vec![Err(error)]);
    let error = rest_page(&client, &repo, cursor(&repo)).await.unwrap_err();
    assert_eq!(error.code, "provider_auth_required");
    assert_eq!(client.requests().len(), 1);
}
