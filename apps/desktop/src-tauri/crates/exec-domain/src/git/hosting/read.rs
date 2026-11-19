use super::process::{invalid, Budget};
use super::repository::{number, text};
use super::types::{Collection, PullRequestPageRequest, PullRequestSnapshot};
use super::{normalize, query};
use crate::reliability::ServiceError;
use serde_json::{json, Value};
use std::path::Path;

pub async fn snapshot(
    root: &Path,
    requested_number: Option<u64>,
    identity: super::identity::RepositoryIdentity,
    budget: &Budget,
) -> Result<PullRequestSnapshot, ServiceError> {
    let repository = identity.base;
    let number = match requested_number {
        Some(value) => Some(number(value)?),
        None => query::current_number(root, &repository, &identity.head, budget).await?,
    };
    let Some(number) = number else {
        return Ok(PullRequestSnapshot {
            repository,
            default_branch: identity.default_branch,
            pull_request: None,
        });
    };
    let fields = format!("number title body url state isDraft baseRefName headRefName headRefOid mergeable reviewDecision \
        comments(first:100){{nodes{{{}}}{}}} reviews(first:100){{nodes{{{}}}{}}} \
        reviewThreads(first:100){{nodes{{{}}}{}}} files(first:100){{nodes{{{}}}{}}} \
        commits(last:1){{nodes{{commit{{statusCheckRollup{{contexts(first:100){{nodes{{{}}}{}}}}}}}}}}}",
        query::COMMENT,query::PAGE_INFO,query::REVIEW,query::PAGE_INFO,query::thread_fields(),query::PAGE_INFO,
        query::FILE,query::PAGE_INFO,query::CHECK,query::PAGE_INFO);
    let pr = query::pull_request(root, &repository, number, &fields, budget).await?;
    Ok(PullRequestSnapshot {
        repository,
        default_branch: identity.default_branch,
        pull_request: Some(
            serde_json::from_value(normalize::snapshot(pr)?)
                .map_err(|_| super::process::unavailable())?,
        ),
    })
}

pub(super) async fn page(
    root: &Path,
    request: &PullRequestPageRequest,
    repository: &str,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    number(request.number)?;
    text(&request.cursor, 1024, true)?;
    if matches!(request.collection, Collection::Checks) {
        super::repository::oid(request.head_oid.as_deref().ok_or_else(invalid)?)?;
    }
    let mut vars = query::variables(repository, request.number);
    vars["cursor"] = json!(request.cursor);
    let (source, fields, map): (&str, String, fn(&Value) -> Value) = match request.collection {
        Collection::Comments => ("comments", query::COMMENT.into(), normalize::comment),
        Collection::Reviews => ("reviews", query::REVIEW.into(), normalize::review),
        Collection::Threads => ("reviewThreads", query::thread_fields(), normalize::thread),
        Collection::Files => ("files", query::FILE.into(), Value::clone),
        Collection::Checks => ("contexts", query::CHECK.into(), normalize::check),
        Collection::ThreadComments => {
            let id = request.thread_id.as_deref().ok_or_else(invalid)?;
            // Verify the arbitrary GraphQL node before permitting its body to leave native scope.
            query::verified_thread(root, repository, request.number, id, "id", budget).await?;
            let query = format!("query($id:ID!,$cursor:String!){{node(id:$id){{... on PullRequestReviewThread{{comments(first:100,after:$cursor){{nodes{{{}}}{}}}}}}}}}",query::LINE_COMMENT,query::PAGE_INFO);
            let data = query::graphql(
                root,
                query,
                json!({"id":id,"cursor":request.cursor}),
                budget,
            )
            .await?;
            return normalize::connection(&data["node"]["comments"], normalize::comment);
        }
    };
    if request.thread_id.is_some() {
        return Err(invalid());
    }
    let connection = format!(
        "{source}(first:100,after:$cursor){{nodes{{{fields}}}{}}}",
        query::PAGE_INFO
    );
    let selection = if matches!(request.collection, Collection::Checks) {
        format!(
            "headRefOid commits(last:1){{nodes{{commit{{statusCheckRollup{{{connection}}}}}}}}}"
        )
    } else {
        connection
    };
    let query = format!("query($owner:String!,$name:String!,$number:Int!,$cursor:String!){{repository(owner:$owner,name:$name){{pullRequest(number:$number){{{selection}}}}}}}");
    let data = query::graphql(root, query, vars, budget).await?;
    let pr = &data["repository"]["pullRequest"];
    let connection = if matches!(request.collection, Collection::Checks) {
        super::actions::require_head(pr, request.head_oid.as_deref().ok_or_else(invalid)?)?;
        &pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]
    } else {
        &pr[source]
    };
    normalize::connection(connection, map)
}
