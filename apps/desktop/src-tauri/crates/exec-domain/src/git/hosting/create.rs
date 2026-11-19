use super::process::{api, invalid, Budget};
use super::repository::{oid, text};
use super::{query, types::PullRequestAction};
use crate::reliability::ServiceError;
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn payload(
    head_repository: &str,
    branch: &str,
    title: &str,
    body: &str,
    base: &str,
    draft: bool,
) -> Result<Value, ServiceError> {
    text(title, 256, true)?;
    text(body, 65_536, false)?;
    text(base, 255, true)?;
    text(branch, 255, true)?;
    super::super::safe_git_ref(base)?;
    let (owner, name) = head_repository.split_once('/').ok_or_else(invalid)?;
    Ok(
        json!({"title":title,"body":body,"base":base,"head":format!("{owner}:{branch}"),"head_repo":name,"draft":draft}),
    )
}

pub(super) async fn create(
    root: &Path,
    repository: &str,
    head_repository: &str,
    request: &PullRequestAction,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    let PullRequestAction::Create {
        title,
        body,
        base,
        draft,
        head_oid,
    } = request
    else {
        return Err(invalid());
    };
    oid(head_oid)?;
    let output = super::super::git_spec(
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
    .map_err(|_| invalid())?;
    if output.stdout_truncated {
        return Err(invalid());
    }
    let branch = output.stdout.trim();
    let local = super::super::git_spec(
        root,
        vec!["rev-parse".into(), "HEAD".into()],
        None,
        budget.policy()?,
        4096,
    )
    .await
    .map_err(|_| invalid())?;
    if local.stdout_truncated {
        return Err(invalid());
    }
    let (owner, name) = head_repository.split_once('/').ok_or_else(invalid)?;
    let data = query::graphql(root,"query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){target{oid}}}}".into(),
        json!({"owner":owner,"name":name,"ref":format!("refs/heads/{branch}")}),budget).await?;
    validate_published_head(
        head_oid,
        local.stdout.trim(),
        data.pointer("/repository/ref/target/oid")
            .and_then(Value::as_str),
    )?;
    let payload = payload(head_repository, branch, title, body, base, *draft)?;
    api(
        root,
        "POST",
        &format!("repos/{repository}/pulls"),
        Some(&payload),
        budget,
    )
    .await
}

pub(super) fn validate_published_head(
    expected: &str,
    local: &str,
    published: Option<&str>,
) -> Result<(), ServiceError> {
    if local != expected {
        return Err(ServiceError::new(
            "github_head_changed",
            "This branch has new commits. Refresh before creating a pull request.",
            true,
        ));
    }
    if published != Some(expected) {
        return Err(ServiceError::new(
            "github_publish_required",
            "Publish this branch and its latest commits before creating a pull request.",
            false,
        ));
    }
    Ok(())
}
