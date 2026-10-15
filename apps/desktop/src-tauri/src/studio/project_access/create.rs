use super::*;

/// Caller owns publication authorization and retains the global native admission permit.
pub(crate) async fn create_checked<F, Fut>(
    state: &Arc<StudioState>,
    owner: &Grant,
    root: files::Root,
    title: &str,
    deadline: Deadline,
    before_effect: F,
) -> Result<CreatedProject, ServiceError>
where
    F: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>> + Send,
{
    require_owner(state, owner)?;
    let grant = owner.clone();
    let title = files::title(title)?.to_owned();
    state
        .fonts
        .install(state, grant.local_epoch, deadline)
        .await?;
    before_effect(deadline).await?;
    require_owner(state, owner)?;
    let checked = grant.clone();
    let canvas_title = title.clone();
    let (directory, slug) = state
        .blocking(deadline, Duration::from_secs(42), move || {
            files::create_folder(&checked, root, &canvas_title)
        })
        .await?;
    state.require_epoch(grant.local_epoch)?;
    // Once dispatched, an uncertain creation is retained. It is never replayed or deleted.
    before_effect(deadline).await?;
    require_owner(state, owner)?;
    let value = state
        .host
        .call(
            grant.local_epoch,
            "project.create",
            json!({"projectDir":directory,"title":title}),
            deadline,
        )
        .await?;
    let project_id = value
        .get("projectId")
        .and_then(Value::as_str)
        .filter(|id| manifest::project_id(id))
        .ok_or_else(errors::unavailable)?
        .to_owned();
    if value.get("slug").and_then(Value::as_str) != Some(slug.as_str()) {
        return Err(errors::unavailable());
    }
    let checked = grant.clone();
    let checked_slug = slug.clone();
    let expected_id = project_id.clone();
    state
        .blocking(deadline, Duration::from_secs(42), move || {
            let directory = files::project(&checked, root, &checked_slug)?;
            if manifest::read(&directory)?.id != expected_id {
                return Err(errors::unavailable());
            }
            Ok(())
        })
        .await?;
    state.require_epoch(grant.local_epoch)?;
    Ok(CreatedProject {
        project_id,
        dir_label: files::dir_label(root, &slug),
        draft: root == files::Root::Drafts,
        slug,
    })
}
