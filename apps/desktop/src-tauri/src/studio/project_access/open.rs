use super::*;

/// Caller holds the existing global native admission permit throughout this helper.
pub(crate) async fn open_checked<F, Fut>(
    state: &Arc<StudioState>,
    owner: &Grant,
    target: OpenTarget<'_>,
    client_id: &str,
    state_vector: Option<&str>,
    deadline: Deadline,
    before_effect: F,
) -> Result<OpenedProject, ServiceError>
where
    F: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>> + Send,
{
    open_impl(
        state,
        owner,
        target,
        None,
        client_id,
        state_vector,
        deadline,
        before_effect,
    )
    .await
}

/// Resolve the identity in the same checked read that admits the native project.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn open_checked_with_identity<F, Fut>(
    state: &Arc<StudioState>,
    owner: &Grant,
    target: OpenTarget<'_>,
    expected: &str,
    client_id: &str,
    deadline: Deadline,
    before_effect: F,
) -> Result<OpenedProject, ServiceError>
where
    F: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>> + Send,
{
    open_impl(
        state,
        owner,
        target,
        Some(expected),
        client_id,
        None,
        deadline,
        before_effect,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn open_impl<F, Fut>(
    state: &Arc<StudioState>,
    owner: &Grant,
    target: OpenTarget<'_>,
    expected: Option<&str>,
    client_id: &str,
    state_vector: Option<&str>,
    deadline: Deadline,
    before_effect: F,
) -> Result<OpenedProject, ServiceError>
where
    F: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>> + Send,
{
    let native_target = expected.map(str::to_owned);
    let OpenTarget {
        root,
        slug,
        editor_project_id,
        observation,
    } = target;
    require_owner(state, owner)?;
    crate::studio::validation::id(client_id)?;
    if let Some(vector) = state_vector {
        crate::studio::validation::validate_update(vector)?;
    }
    let _lease = state.host.lease();
    let grant = owner.clone();
    let _opening = tokio::time::timeout(
        deadline.remaining(Duration::from_secs(42))?,
        state.opening.lock(),
    )
    .await
    .map_err(|_| errors::timeout())?;
    state.require_epoch(grant.local_epoch)?;
    if native_target.is_some() {
        before_effect(deadline).await?;
    }
    let expected = expected.or(editor_project_id);
    let root = if root.is_editor() {
        super::editor_placement::resolve(
            state,
            &grant,
            root,
            slug,
            expected.ok_or_else(errors::invalid)?,
            deadline,
            &before_effect,
        )
        .await?
    } else {
        root
    };
    let expected = expected.map(str::to_owned);
    let checked_grant = grant.clone();
    let checked_slug = slug.to_owned();
    let (directory, manifest, wiring_dir, blob_dir) = state
        .blocking(deadline, Duration::from_secs(42), move || {
            let directory = files::project(&checked_grant, root, &checked_slug)?;
            let manifest = manifest::read(&directory)?;
            if expected.is_some_and(|id| manifest.id != id) {
                return Err(ServiceError::new(
                    "not_found",
                    "This Canvas is unavailable.",
                    false,
                ));
            }
            let wiring_dir = files::wiring(&checked_grant, root, &checked_slug)?;
            let blob_dir = files::blobs(&checked_grant)?;
            Ok::<_, ServiceError>((directory, manifest, wiring_dir, blob_dir))
        })
        .await?;
    state.require_epoch(grant.local_epoch)?;
    state
        .blobs
        .reclaim_old(blob_dir.clone(), deadline, state.io.clone())
        .await?;
    state.require_epoch(grant.local_epoch)?;
    observation.mark();
    let mut font_observation = observation.fonts();
    state
        .fonts
        .install_observed(state, grant.local_epoch, deadline, &mut font_observation)
        .await?;
    observation.set_fonts(font_observation);
    observation.mark();
    let generation = state.host.generation();
    let host = state
        .host
        .current_connection(grant.local_epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let candidate = Arc::new(Project {
        id: manifest.id.clone(),
        slug: slug.to_owned(),
        root,
        directory,
        wiring_dir,
        blob_dir,
        grant: grant.clone(),
        generation: AtomicU64::new(generation),
        clients: Mutex::new(HashMap::new()),
        saved_hashes: Mutex::new(HashMap::new()),
        media: Mutex::new(
            manifest
                .media
                .into_iter()
                .map(|media| (media.hash.clone(), media))
                .collect(),
        ),
        active_generations: AtomicUsize::new(0),
        timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
        runs: Mutex::new(HashMap::new()),
        touched: Mutex::new(Instant::now()),
        watcher: Mutex::new(None),
    });
    let project = state.admit(candidate)?;
    if native_target.is_some() {
        crate::studio::authority::same_grant(&grant, &project.grant)?;
    }
    before_effect(deadline).await?;
    require_owner(state, owner)?;
    let acquired = project.bind_client(client_id, generation, host.clone())?;
    observation.mark();
    let result=async {
    let mut args=json!({"projectDir":project.directory,
        "wiringDir":project.wiring_dir,"blobDir":project.blob_dir,"clientId":client_id,"actor":grant.actor,"readOnly":grant.read_only,
    });
    if let Some(id) = native_target {
        args["nativeTarget"] = json!({
            "id": id,
            "metadataOnly": true,
        });
    }
    if let Some(vector)=state_vector {args["stateVector"]=Value::String(vector.to_owned());}
    let request_id=state.host.next_request_id()?;
    let result=host.call(request_id,"project.open",args,deadline.remaining(Duration::from_secs(30))?).await;
    observation.mark();
    let result=match result {
        Ok(value)=>tokio::time::timeout(deadline.remaining(Duration::from_secs(42))?,
            state.blobs.receive(project.clone(),host.clone(),value,deadline,state.io.clone())).await.map_err(|_|errors::timeout())?,
        Err(error)=>Err(error),
    };
    let value=result?;
    crate::studio::response_validation::open(&value,&project.id)?;
    if project.watcher.lock().map_err(|_|errors::unavailable())?.is_none() {
        let owner=Arc::downgrade(state);
        let watched=Arc::downgrade(&project);
        let watch=state.blocking(deadline,Duration::from_secs(42),move||watcher::start(owner,watched)).await?;
        *project.watcher.lock().map_err(|_|errors::unavailable())?=Some(watch);
    }
    state.require_epoch(grant.local_epoch)?;
    if state.host.generation()!=generation || !host.alive.load(Ordering::Acquire) {return Err(errors::unavailable());}
    crate::studio::video::commands::media::ensure_project_audio_peaks_derived(
        state, &project, deadline,
    ).await;
    state.require_epoch(grant.local_epoch)?;
    observation.mark();
    Ok(value)
    }.await;
    match result {
        Ok(value) => Ok(OpenedProject { project, value }),
        Err(error) => {
            if acquired {
                // Only this invocation's new capability is revoked; its old process remains owned.
                let _ = project.retire_client(client_id, &state.close_owner);
                state
                    .file_operations
                    .cancel_project(&project.id, Some(client_id));
                state.retirements.notify_one();
            }
            Err(error)
        }
    }
}
