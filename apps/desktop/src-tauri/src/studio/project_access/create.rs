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
    let _lease = state.host.lease();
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
            create_args(state, &directory, &title),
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

/// The Host create arguments. A device default image model, when one is chosen, seeds the new canvas's saved
/// model; with none (or an unreadable file) the Host keeps its built-in default, so creation never fails on it.
fn create_args(state: &StudioState, directory: &std::path::Path, title: &str) -> Value {
    let mut args = json!({"projectDir":directory,"title":title});
    let model = crate::studio::generation::device_default::directory(state)
        .and_then(|dir| crate::studio::generation::device_default::read(&dir));
    if let Some(model) = model {
        args["imageModel"] = json!(model);
    }
    args
}
