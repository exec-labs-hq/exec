use super::*;

/// Resolve the exact editor tab. A migrated project must be closed and flushed before moving its
/// directory or the host could continue writing to the legacy path.
pub(super) async fn resolve<F, Fut>(
    state: &Arc<StudioState>,
    grant: &Grant,
    root: files::Root,
    slug: &str,
    id: &str,
    deadline: Deadline,
    before_effect: &F,
) -> Result<files::Root, ServiceError>
where
    F: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>> + Send,
{
    let checked = grant.clone();
    let name = slug.to_owned();
    let expected = id.to_owned();
    let (actual, path) = state
        .blocking(deadline, Duration::from_secs(42), move || {
            files::editor_project(&checked, root, &name, &expected)
        })
        .await?;
    if actual == root || grant.read_only {
        return Ok(actual);
    }
    before_effect(deadline).await?;
    if let Some(project) = state
        .projects
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(id)
    {
        if project.directory != path || !project.idle() {
            return Err(errors::busy());
        }
    }
    state
        .host
        .call(
            grant.local_epoch,
            "project.unload",
            json!({"projectId": id, "projectDir": path}),
            deadline,
        )
        .await?;
    state.release_idle(id)?;
    before_effect(deadline).await?;
    let (checked, name, expected) = (grant.clone(), slug.to_owned(), id.to_owned());
    let owner = state.clone();
    state
        .blocking(deadline, Duration::from_secs(42), move || {
            require_owner(&owner, &checked)?;
            files::migrate_editor(&checked, root, &name, &expected)
        })
        .await?;
    Ok(root)
}
