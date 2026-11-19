use super::process::{api, unavailable, Budget};
use crate::reliability::ServiceError;
use serde_json::{json, Value};
use std::path::Path;

pub(super) const COMMENT: &str = "id databaseId author{login} body url createdAt";
pub(super) const LINE_COMMENT: &str =
    "id databaseId author{login} body url createdAt path line diffHunk";
pub(super) const PAGE_INFO: &str = "pageInfo{hasNextPage endCursor}";
pub(super) const REVIEW: &str = "id author{login} body state submittedAt url";
pub(super) const FILE: &str = "path additions deletions changeType viewerViewedState";
pub(super) const CHECK: &str = "... on CheckRun{id name status conclusion detailsUrl} ... on StatusContext{id context state targetUrl}";
pub(super) fn thread_fields() -> String {
    format!("id path line isResolved isOutdated comments(first:20){{nodes{{{LINE_COMMENT}}}{PAGE_INFO}}}")
}

pub(super) async fn graphql(
    root: &Path,
    query: String,
    variables: Value,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    let value = api(
        root,
        "POST",
        "graphql",
        Some(&json!({"query":query,"variables":variables})),
        budget,
    )
    .await?;
    value
        .get("data")
        .cloned()
        .filter(|v| !v.is_null())
        .ok_or_else(unavailable)
}

pub(super) fn variables(repository: &str, number: u64) -> Value {
    let (owner, name) = repository
        .split_once('/')
        .expect("validated GitHub repository");
    json!({"owner":owner,"name":name,"number":number})
}

pub(super) async fn pull_request(
    root: &Path,
    repository: &str,
    number: u64,
    fields: &str,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    let query = format!("query($owner:String!,$name:String!,$number:Int!){{repository(owner:$owner,name:$name){{pullRequest(number:$number){{{fields}}}}}}}");
    let data = graphql(root, query, variables(repository, number), budget).await?;
    data.pointer("/repository/pullRequest")
        .filter(|v| !v.is_null())
        .cloned()
        .ok_or_else(|| {
            ServiceError::new(
                "github_pr_missing",
                "This pull request is no longer available. Refresh pull requests and try again.",
                false,
            )
        })
}

pub(super) async fn current_number(
    root: &Path,
    repository: &str,
    head_repository: &str,
    budget: &Budget,
) -> Result<Option<u64>, ServiceError> {
    let branch = match super::super::git_spec(
        root,
        vec![
            "symbolic-ref".into(),
            "--quiet".into(),
            "--short".into(),
            "HEAD".into(),
        ],
        None,
        budget.policy()?,
        4096,
    )
    .await
    {
        Ok(output) if !output.stdout_truncated => output.stdout.trim().to_owned(),
        Ok(_) => return Err(unavailable()),
        Err(failure)
            if failure
                .output
                .as_ref()
                .is_some_and(|o| o.exit_code == Some(1)) =>
        {
            return Ok(None)
        }
        Err(_) => return Err(unavailable()),
    };
    let query = "query($owner:String!,$name:String!,$head:String!){repository(owner:$owner,name:$name){pullRequests(headRefName:$head,states:[OPEN],first:100){nodes{number headRepository{nameWithOwner}}pageInfo{hasNextPage}}}}";
    let mut vars = variables(repository, 1);
    vars.as_object_mut()
        .expect("object variables")
        .remove("number");
    vars["head"] = json!(branch);
    let data = graphql(root, query.into(), vars, budget).await?;
    select_number(&data, head_repository)
}

pub(super) fn select_number(
    data: &Value,
    head_repository: &str,
) -> Result<Option<u64>, ServiceError> {
    let nodes = data
        .pointer("/repository/pullRequests/nodes")
        .and_then(Value::as_array)
        .ok_or_else(unavailable)?;
    let matches: Vec<_> = nodes
        .iter()
        .filter(|v| {
            v.pointer("/headRepository/nameWithOwner")
                .and_then(Value::as_str)
                .is_some_and(|r| r.eq_ignore_ascii_case(head_repository))
        })
        .collect();
    if matches.len() > 1 {
        return Err(ServiceError::new(
            "github_pr_ambiguous",
            "More than one pull request uses this branch. Open a pull request by number.",
            false,
        ));
    }
    if data
        .pointer("/repository/pullRequests/pageInfo/hasNextPage")
        .and_then(Value::as_bool)
        == Some(true)
    {
        return Err(unavailable());
    }
    Ok(matches.first().and_then(|v| v["number"].as_u64()))
}

pub(super) async fn verified_thread(
    root: &Path,
    repository: &str,
    number: u64,
    id: &str,
    fields: &str,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    super::repository::number(number)?;
    super::repository::node_id(id)?;
    let query = format!("query($id:ID!){{node(id:$id){{... on PullRequestReviewThread{{pullRequest{{number repository{{nameWithOwner}}}} {fields}}}}}}}");
    let data = graphql(root, query, json!({"id":id}), budget).await?;
    let node = &data["node"];
    if node.pointer("/pullRequest/number").and_then(Value::as_u64) != Some(number)
        || !node
            .pointer("/pullRequest/repository/nameWithOwner")
            .and_then(Value::as_str)
            .is_some_and(|r| r.eq_ignore_ascii_case(repository))
    {
        return Err(super::process::invalid());
    }
    Ok(node.clone())
}
