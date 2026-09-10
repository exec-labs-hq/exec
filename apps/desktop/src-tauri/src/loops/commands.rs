//! The finite command surface React may call.
//!
//! React supplies intent and validated ids. It never supplies a path, a process,
//! SQL, an actor identity, or a schedule it computed itself: every one of those
//! is resolved here from the signed-in session and the stored definition, so a
//! renderer bug cannot become a filesystem or authorization bug.
//!
//! Every command is short. Anything that touches the database runs on the
//! blocking pool, and nothing here waits for a Run to finish.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::auth::AuthService;
use crate::loops::report;
use crate::loops::schedule::{self, ResolvedSchedule};
use crate::loops::LoopRuntime;
use crate::reliability::ServiceError;
use crate::store::loops::{
    Admission, LoopPatch, LoopRecord, LoopState, LoopType, LoopViewDetails, LoopWorkspaceEntry,
    NewLoop, RunCursor, RunLocation, RunRecord, Schedule, SyncTarget,
};
use crate::store::Store;

const MAX_NAME_BYTES: usize = 120;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;
const MIN_RUN_SECONDS: i64 = 60;
const MAX_RUN_SECONDS: i64 = 24 * 60 * 60;

fn invalid(message: &str) -> ServiceError {
    ServiceError::new("invalid_request", message, false)
}

fn signed_out() -> ServiceError {
    ServiceError::new("authentication_required", "Sign in to use Loops.", false)
}

fn unavailable() -> ServiceError {
    ServiceError::new("unavailable", "Loops are unavailable right now.", true)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Who is acting, and where.
///
/// Every interactive command needs both. Ownership alone is not a boundary:
/// somebody with two workspaces has every right to both, and still must not be
/// able to act on a Loop in one of them while working in the other - not from
/// a screen left open since they switched, and not from a renderer that has
/// been tampered with. Background work deliberately crosses organizations,
/// because a Loop does not stop keeping time when its owner switches
/// workspace; nothing a person clicks does.
struct Scope {
    user_id: String,
    organization_id: String,
}

/// The signed-in person and the workspace they are in, when there is one.
///
/// Having no active organization is an ordinary state for a *read*: there is
/// simply nothing to show. Refusing instead would turn "you have not chosen a
/// workspace" into a screen that looks broken.
fn viewer(auth: &AuthService) -> Result<Option<(String, String)>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(signed_out)?;
    Ok(auth
        .active_organization_id()
        .map(|organization_id| (user_id, organization_id)))
}

fn session(auth: &AuthService) -> Result<Scope, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(signed_out)?;
    let organization_id = auth.active_organization_id().ok_or_else(|| {
        ServiceError::new(
            "organization_required",
            "Choose a workspace before working on Loops.",
            false,
        )
    })?;
    Ok(Scope {
        user_id,
        organization_id,
    })
}

/// Refuse anything outside the workspace the person is in.
///
/// One message for every reason - not this person's, not this workspace's, not
/// there at all - so a command cannot be used to find out what exists
/// elsewhere.
fn out_of_scope() -> ServiceError {
    ServiceError::new("not_found", "That Loop is unavailable.", false)
}

/// Confirm a Loop is inside this scope before anything acts on it.
async fn guard_loop(store: &Arc<Store>, scope: &Scope, loop_id: &str) -> Result<(), ServiceError> {
    let lookup = store.clone();
    let user_id = scope.user_id.clone();
    let loop_id = loop_id.to_string();
    let owner = blocking(move || lookup.loop_organization(&user_id, &loop_id)).await?;
    match owner {
        Some(organization_id) if organization_id == scope.organization_id => Ok(()),
        _ => Err(out_of_scope()),
    }
}

/// Confirm a Run is inside this scope before anything acts on it.
async fn guard_run(store: &Arc<Store>, scope: &Scope, run_id: &str) -> Result<(), ServiceError> {
    let lookup = store.clone();
    let user_id = scope.user_id.clone();
    let run_id = run_id.to_string();
    let owner = blocking(move || lookup.run_organization(&user_id, &run_id)).await?;
    match owner {
        Some(organization_id) if organization_id == scope.organization_id => Ok(()),
        _ => Err(out_of_scope()),
    }
}

/// What React sends to define a Loop. Deliberately not the stored shape: there is
/// no version, no cursor, and no next-due here, because those are ours.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopDefinitionInput {
    pub project_id: String,
    pub name: String,
    pub objective: String,
    #[serde(rename = "type")]
    pub loop_type: String,
    pub schedule: Option<Schedule>,
    pub max_run_seconds: i64,
}

/// A Loop plus the derived facts every surface needs, resolved once here so two
/// screens cannot compute them differently.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopView {
    #[serde(flatten)]
    pub definition: LoopRecord,
    pub project_name: String,
    pub latest_run: Option<RunRecord>,
    /// The newest admission decision, so "why did this not run last night" has an
    /// answer on the screen instead of in a log.
    pub latest_decision: Option<AdmissionDecisionView>,
    pub sync_state: SyncState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdmissionDecisionView {
    pub decided_at_ms: i64,
    pub occurrence_ms: Option<i64>,
    pub decision: String,
    pub reason_code: String,
}

/// How this Loop's organization copy is doing. Never affects execution.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SyncState {
    Synced,
    WaitingForConnection,
    NeedsAttention,
}

fn validate(input: &LoopDefinitionInput) -> Result<(LoopType, Option<Schedule>), ServiceError> {
    let name = input.name.trim();
    if name.is_empty() || name.len() > MAX_NAME_BYTES {
        return Err(invalid("Give this Loop a shorter name."));
    }
    let objective = input.objective.trim();
    if objective.is_empty() || objective.len() > MAX_OBJECTIVE_BYTES {
        return Err(invalid("Describe what this Loop should do."));
    }
    if !(MIN_RUN_SECONDS..=MAX_RUN_SECONDS).contains(&input.max_run_seconds) {
        return Err(invalid(
            "Choose a time limit between 1 minute and 24 hours.",
        ));
    }
    match input.loop_type.as_str() {
        "goal" => {
            if input.schedule.is_some() {
                return Err(invalid("A goal Loop does not have a schedule."));
            }
            Ok((LoopType::Goal, None))
        }
        "scheduled" => {
            let schedule = input
                .schedule
                .clone()
                .ok_or_else(|| invalid("Choose when this Loop should run."))?;
            let resolved = ResolvedSchedule::parse(&schedule)
                .map_err(|_| invalid("Choose a valid time and time zone."))?;
            // A Run holds its Loop's only active place until it ends. A limit at
            // least as long as the gap between occurrences means the next one can
            // never start, so the person has configured a Loop that will silently
            // skip forever. Refuse it now rather than let them find out in a week.
            if input.max_run_seconds >= schedule::shortest_interval_seconds(schedule.weekdays) {
                return Err(invalid(
                    "Shorten the time limit so it finishes before the next run is due.",
                ));
            }
            let _ = resolved;
            Ok((LoopType::Scheduled, Some(schedule)))
        }
        // Event exists in the interface as a disabled option and nowhere else.
        _ => Err(invalid("That kind of Loop is not available yet.")),
    }
}

async fn blocking<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(work).await {
        Ok(Ok(value)) => Ok(value),
        // A store error is already a sentence written for a person.
        Ok(Err(message)) => Err(ServiceError::new("loop_unavailable", &message, false)),
        Err(_) => Err(unavailable()),
    }
}

/// Create a Loop. A goal Loop starts immediately; a scheduled one waits.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_create_loop(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    definition: LoopDefinitionInput,
) -> Result<LoopView, ServiceError> {
    let scope = session(&auth)?;
    let (user_id, organization_id) = (scope.user_id, scope.organization_id);
    let (loop_type, validated_schedule) = validate(&definition)?;
    let next_due_at_ms = match (&loop_type, &validated_schedule) {
        (LoopType::Scheduled, Some(schedule)) => ResolvedSchedule::parse(schedule)
            .ok()
            .and_then(|resolved| resolved.next_after(chrono::Utc::now()))
            .map(schedule::to_ms),
        _ => None,
    };
    let input = NewLoop {
        id: format!("loop_{}", uuid::Uuid::new_v4()),
        organization_id,
        project_id: definition.project_id.clone(),
        name: definition.name.trim().to_string(),
        objective: definition.objective.trim().to_string(),
        loop_type,
        schedule: validated_schedule,
        max_run_seconds: definition.max_run_seconds,
        next_due_at_ms,
    };
    let create_store = store.inner().clone();
    let created = blocking(move || create_store.create_loop(&user_id, &input, now_ms())).await?;
    wake(&app);
    view(&app, store.inner().clone(), created).await
}

/// Every Loop this person owns in the workspace they are in.
///
/// Scoped to the active organization, like every other surface and mutation
/// here. Background scheduling deliberately crosses organizations - a Loop
/// keeps time whoever is looking - but what is shown and what can be acted on
/// is the workspace the person chose.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_list_loops(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<Vec<LoopView>, ServiceError> {
    let Some((user_id, organization_id)) = viewer(&auth)? else {
        return Ok(Vec::new());
    };
    let list_store = store.inner().clone();
    // Two queries for the list and four for everything derived from it,
    // whatever its length. Resolving each Loop on its own turned one refresh
    // into five round trips per row.
    let (records, details) = blocking(move || {
        let records = list_store.list_loops(&user_id, &organization_id)?;
        let details = list_store.loop_index_details(&user_id, &organization_id)?;
        Ok((records, details))
    })
    .await?;
    Ok(records
        .into_iter()
        .map(|record| {
            let detail = details.get(&record.id).cloned().unwrap_or_default();
            assemble(record, detail)
        })
        .collect())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_get_loop(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    loop_id: String,
) -> Result<LoopView, ServiceError> {
    let scope = session(&auth)?;
    guard_loop(store.inner(), &scope, &loop_id).await?;
    let user_id = scope.user_id.clone();
    let get_store = store.inner().clone();
    let record = blocking(move || get_store.get_loop(&user_id, &loop_id))
        .await?
        .ok_or_else(|| ServiceError::new("not_found", "That Loop is unavailable.", false))?;
    view(&app, store.inner().clone(), record).await
}

/// Edit a Loop, refusing a stale expected version.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_update_loop(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    loop_id: String,
    expected_version: i64,
    definition: LoopDefinitionInput,
    state: Option<String>,
) -> Result<LoopView, ServiceError> {
    let scope = session(&auth)?;
    guard_loop(store.inner(), &scope, &loop_id).await?;
    let user_id = scope.user_id.clone();
    let (requested_type, validated_schedule) = validate(&definition)?;
    let requested_state = match state.as_deref() {
        None => None,
        Some("enabled") => Some(LoopState::Enabled),
        Some("paused") => Some(LoopState::Paused),
        Some(_) => return Err(invalid("That Loop state is not available.")),
    };
    // Recomputed here rather than trusted from the renderer, and cleared when the
    // Loop is paused so a paused Loop cannot advertise a next run it will not
    // make.
    let next_due_at_ms = match (&validated_schedule, requested_state) {
        (_, Some(LoopState::Paused)) => Some(None),
        (Some(schedule), _) => Some(
            ResolvedSchedule::parse(schedule)
                .ok()
                .and_then(|resolved| resolved.next_after(chrono::Utc::now()))
                .map(schedule::to_ms),
        ),
        (None, _) => None,
    };
    let patch = LoopPatch {
        // Carried so the store can refuse a changed trigger instead of
        // discarding it silently.
        loop_type: Some(requested_type),
        name: Some(definition.name.trim().to_string()),
        objective: Some(definition.objective.trim().to_string()),
        state: requested_state,
        schedule: validated_schedule,
        max_run_seconds: Some(definition.max_run_seconds),
        next_due_at_ms,
    };
    let update_store = store.inner().clone();
    let updated = blocking(move || {
        update_store.update_loop(&user_id, &loop_id, expected_version, &patch, now_ms())
    })
    .await?;
    wake(&app);
    view(&app, store.inner().clone(), updated).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_delete_loop(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    loop_id: String,
    expected_version: i64,
) -> Result<(), ServiceError> {
    let scope = session(&auth)?;
    guard_loop(store.inner(), &scope, &loop_id).await?;
    let user_id = scope.user_id.clone();
    let delete_store = store.inner().clone();
    blocking(move || delete_store.delete_loop(&user_id, &loop_id, expected_version, now_ms()))
        .await?;
    wake(&app);
    Ok(())
}

/// One page of a Loop's Runs.
///
/// `after` is the last Run the caller already has, not an offset. History grows
/// at the top, so an offset page would skip or repeat rows exactly when a Run
/// is admitted while somebody is reading.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_list_loop_runs(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    loop_id: String,
    limit: Option<i64>,
    after_created_at_ms: Option<i64>,
    after_run_id: Option<String>,
) -> Result<Vec<RunRecord>, ServiceError> {
    let scope = session(&auth)?;
    guard_loop(store.inner(), &scope, &loop_id).await?;
    let user_id = scope.user_id.clone();
    let cursor = match (after_created_at_ms, after_run_id) {
        (Some(created_at_ms), Some(id)) if id.len() <= 128 => Some(RunCursor { created_at_ms, id }),
        (None, None) => None,
        _ => return Err(invalid("That request could not be completed.")),
    };
    let list_store = store.inner().clone();
    blocking(move || list_store.list_loop_runs(&user_id, &loop_id, limit.unwrap_or(50), cursor))
        .await
}

/// The outcome of asking a Loop to run now, in the words the interface uses.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOutcome {
    pub run_id: Option<String>,
    pub admitted: bool,
    pub reason_code: Option<String>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_start_loop_run(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    loop_id: String,
    request_id: String,
) -> Result<StartOutcome, ServiceError> {
    let scope = session(&auth)?;
    guard_loop(store.inner(), &scope, &loop_id).await?;
    let user_id = scope.user_id.clone();
    // The request id makes a retried click, or a command replayed after a lost
    // response, return the Run it already created instead of starting a second.
    if request_id.is_empty() || request_id.len() > 128 {
        return Err(invalid("That request could not be completed."));
    }
    let start_store = store.inner().clone();
    let outcome =
        blocking(move || start_store.start_loop_run(&user_id, &loop_id, &request_id, now_ms()))
            .await?;
    wake(&app);
    Ok(match outcome {
        Admission::Admitted(run_id) => StartOutcome {
            run_id: Some(run_id),
            admitted: true,
            reason_code: None,
        },
        Admission::Existing(run_id) => StartOutcome {
            run_id: Some(run_id),
            admitted: false,
            reason_code: Some("already_running".into()),
        },
        Admission::Skipped(reason) => StartOutcome {
            run_id: None,
            admitted: false,
            reason_code: Some(reason.as_str().to_string()),
        },
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_stop_loop_run(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    run_id: String,
    expected_version: i64,
) -> Result<RunRecord, ServiceError> {
    let scope = session(&auth)?;
    guard_run(store.inner(), &scope, &run_id).await?;
    let user_id = scope.user_id.clone();
    let stop_store = store.inner().clone();
    let run =
        blocking(move || stop_store.stop_loop_run(&user_id, &run_id, expected_version, now_ms()))
            .await?;
    wake(&app);
    Ok(run)
}

/// Put a blocked Run back in the queue once the person has fixed what blocked it.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_retry_loop_run(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    run_id: String,
    expected_version: i64,
) -> Result<RunRecord, ServiceError> {
    let scope = session(&auth)?;
    guard_run(store.inner(), &scope, &run_id).await?;
    let user_id = scope.user_id.clone();
    let retry_store = store.inner().clone();
    let run =
        blocking(move || retry_store.retry_loop_run(&user_id, &run_id, expected_version, now_ms()))
            .await?;
    wake(&app);
    Ok(run)
}

/// Try publishing a Loop or Run to the organization again.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_retry_loop_sync(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    target: String,
    target_id: String,
) -> Result<(), ServiceError> {
    let scope = session(&auth)?;
    let target = match target.as_str() {
        "loop" => SyncTarget::Loop,
        "run" => SyncTarget::Run,
        _ => return Err(invalid("That request could not be completed.")),
    };
    match target {
        SyncTarget::Loop => guard_loop(store.inner(), &scope, &target_id).await?,
        SyncTarget::Run => guard_run(store.inner(), &scope, &target_id).await?,
    }
    let user_id = scope.user_id.clone();
    let retry_store = store.inner().clone();
    blocking(move || retry_store.retry_loop_sync(&user_id, target, &target_id, now_ms())).await?;
    wake(&app);
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_open_loop_run(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    run_id: String,
) -> Result<RunLocation, ServiceError> {
    let scope = session(&auth)?;
    guard_run(store.inner(), &scope, &run_id).await?;
    let user_id = scope.user_id.clone();
    let open_store = store.inner().clone();
    blocking(move || open_store.loop_run_location(&user_id, &run_id)).await
}

/// A Run's report, and where it came from.
///
/// `NotPulled` is a real answer, not a failure. A report produced on somebody
/// else's Mac exists in the repository, not on this one, until the commit that
/// carries it has been pulled. Saying that plainly is more useful than an empty
/// panel or an error.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum ReportRead {
    Available {
        body: String,
        /// Where this copy came from, so the interface can be honest about who
        /// else can see it. `workspace` and `branch` are both this Mac only.
        source: &'static str,
    },
    NotPulled,
    NotWritten,
    /// The file at the report path is larger than a report may be. Somebody
    /// replaced it, so showing it is neither safe nor useful.
    TooLarge,
}

/// The body of a Run's report.
///
/// Read natively rather than handed to the renderer as a path, so the only file
/// the renderer can ever ask for is this Run's own report, inside a Project this
/// person has open.
///
/// Two roots are tried in order: the Run's worktree, which has the report from
/// the moment the Run is ready, and the Project checkout, which has it once the
/// report is committed and pulled. The second is the only one a teammate has.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_read_loop_run_report(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    project_id: String,
    loop_id: String,
    run_id: String,
) -> Result<ReportRead, ServiceError> {
    let scope = session(&auth)?;
    let (user_id, organization_id) = (scope.user_id.clone(), scope.organization_id.clone());
    let relative = report::relative_path(&loop_id, &run_id);
    let lookup_store = store.inner().clone();
    // One joined authorization, so the Project, the Loop, and the Run supplied
    // by the renderer have to be the same chain the database knows about. Three
    // separate ownership checks would each pass while the combination is a
    // fabrication.
    let sources = blocking(move || {
        lookup_store.loop_report_sources(&user_id, &organization_id, &project_id, &loop_id, &run_id)
    })
    .await?;

    // Three places, in the order that answers the question soonest. The Run's
    // own worktree has the report from the moment the Run is ready. The
    // Project checkout has it once somebody merged and pulled it, which is the
    // only source a teammate has. The commit on the Run's branch is what
    // remains after the workspace has been reclaimed, and it is why reclaiming
    // a workspace does not lose a report.
    let roots: Vec<(String, &'static str)> = [
        sources.worktree_path.map(|path| (path, "workspace")),
        sources.project_path.clone().map(|path| (path, "project")),
    ]
    .into_iter()
    .flatten()
    .collect();
    let read_relative = relative.clone();
    let mut outcome = tauri::async_runtime::spawn_blocking(move || {
        let mut oversized = false;
        for (root, source) in roots {
            match report::read(std::path::Path::new(&root), &read_relative) {
                Ok(body) => return ReportRead::Available { body, source },
                Err(error) if error.kind() == std::io::ErrorKind::InvalidData => oversized = true,
                Err(_) => continue,
            }
        }
        if oversized {
            ReportRead::TooLarge
        } else {
            ReportRead::NotWritten
        }
    })
    .await
    .map_err(|_| unavailable())?;

    if matches!(outcome, ReportRead::NotWritten) {
        if let (Some(project_path), Some(commit)) = (
            sources.project_path.as_deref(),
            sources.commit_sha.as_deref(),
        ) {
            if let Some(body) =
                report::read_committed(std::path::Path::new(project_path), commit, &relative).await
            {
                outcome = ReportRead::Available {
                    body,
                    source: "branch",
                };
            }
        }
    }

    if matches!(outcome, ReportRead::NotWritten) && sources.project_path.is_some() {
        // The Project is on this Mac but the file is not in it: either the
        // report has not been committed and pulled yet, or this Mac never
        // produced the Run.
        return Ok(ReportRead::NotPulled);
    }
    Ok(outcome)
}

/// Run-backed workspaces for the Project tree.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_list_loop_workspaces(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<Vec<LoopWorkspaceEntry>, ServiceError> {
    let Some((user_id, organization_id)) = viewer(&auth)? else {
        return Ok(Vec::new());
    };
    let list_store = store.inner().clone();
    blocking(move || list_store.list_loop_workspaces(&user_id, &organization_id)).await
}

/// Mark one Run as seen, so it stops asking.
///
/// The Run's status is history and is not rewritten by this. What is recorded
/// is that somebody looked, which is the only honest way for a problem to leave
/// the list without pretending it did not happen.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_acknowledge_loop_attention(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    run_id: String,
) -> Result<(), ServiceError> {
    let scope = session(&auth)?;
    guard_run(store.inner(), &scope, &run_id).await?;
    let user_id = scope.user_id.clone();
    let acknowledge_store = store.inner().clone();
    blocking(move || acknowledge_store.acknowledge_loop_attention(&user_id, &run_id, now_ms()))
        .await?;
    let _ = app.emit("exec://loops-changed", ());
    Ok(())
}

/// Whether the background work behind Loops is keeping up.
///
/// Scheduling, preparation, publishing, and reclamation all happen where
/// nobody is watching. Without this, a scheduler that has been failing every
/// pass for a day looks exactly like a Loop that had nothing to do.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopHealthView {
    pub subsystem: String,
    pub state: &'static str,
    pub last_success_ms: Option<i64>,
    pub last_failure_ms: Option<i64>,
    pub last_failure_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopDiagnostics {
    pub subsystems: Vec<LoopHealthView>,
    /// Runs waiting for a slot, and Runs currently executing. Two numbers,
    /// because one of them being high is normal and the other being high for a
    /// long time is not.
    pub waiting_depth: i64,
    pub executing_depth: i64,
    /// How many Projects are the legitimate reason something is waiting.
    pub projects_at_capacity: i64,
    pub oldest_waiting_age_ms: Option<i64>,
    pub outbox_depth: i64,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_loop_diagnostics(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<LoopDiagnostics, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(signed_out)?;
    let queue_store = store.inner().clone();
    let depths = blocking(move || queue_store.loop_queue_depths(&user_id, now_ms())).await?;
    let health = app
        .try_state::<Arc<LoopRuntime>>()
        .map(|runtime| runtime.health_snapshot())
        .unwrap_or_default();
    let now = now_ms();
    let mut subsystems: Vec<LoopHealthView> = health
        .into_iter()
        .map(|(name, pass)| LoopHealthView {
            subsystem: name.to_string(),
            state: pass_state(&pass, now),
            last_success_ms: pass.last_success_ms,
            last_failure_ms: pass.last_failure_ms,
            last_failure_reason: pass.last_failure_reason.map(str::to_string),
        })
        .collect();
    subsystems.sort_by(|left, right| left.subsystem.cmp(&right.subsystem));
    Ok(LoopDiagnostics {
        subsystems,
        waiting_depth: depths.waiting,
        executing_depth: depths.executing,
        projects_at_capacity: depths.projects_at_capacity,
        oldest_waiting_age_ms: depths.oldest_waiting_at_ms.map(|at| (now - at).max(0)),
        outbox_depth: depths.outbox,
    })
}

/// A pass is healthy while it keeps succeeding, delayed when it has not
/// succeeded lately, and failed when its most recent word was a failure.
fn pass_state(pass: &crate::loops::PassHealth, now_ms: i64) -> &'static str {
    const STALE_MS: i64 = 5 * 60 * 1000;
    match (pass.last_success_ms, pass.last_failure_ms) {
        (_, Some(failure)) if Some(failure) > pass.last_success_ms => "failed",
        (Some(success), _) if now_ms - success > STALE_MS => "delayed",
        (Some(_), _) => "healthy",
        (None, Some(_)) => "failed",
        (None, None) => "unknown",
    }
}

/// Assemble the derived view once, so no screen has to compute it twice.
async fn view(
    _app: &AppHandle,
    store: Arc<Store>,
    record: LoopRecord,
) -> Result<LoopView, ServiceError> {
    let loop_id = record.id.clone();
    let details_store = store.clone();
    let details = blocking(move || details_store.loop_view_details(&loop_id)).await?;
    Ok(assemble(record, details))
}

fn assemble(record: LoopRecord, details: LoopViewDetails) -> LoopView {
    LoopView {
        definition: record,
        project_name: details.project_name,
        latest_run: details.latest_run,
        latest_decision: details
            .latest_decision
            .map(|decision| AdmissionDecisionView {
                decided_at_ms: decision.decided_at_ms,
                occurrence_ms: decision.occurrence_ms,
                decision: decision.decision,
                reason_code: decision.reason_code,
            }),
        sync_state: match details.sync {
            crate::store::loops::SyncHealth::Clear => SyncState::Synced,
            crate::store::loops::SyncHealth::Pending => SyncState::WaitingForConnection,
            crate::store::loops::SyncHealth::Dead => SyncState::NeedsAttention,
        },
    }
}

/// Ask the runtime to look now rather than at the next tick. A missed wake costs
/// latency and never correctness, so this never fails a command.
fn wake(app: &AppHandle) {
    if let Some(runtime) = app.try_state::<Arc<LoopRuntime>>() {
        runtime.wake();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn goal() -> LoopDefinitionInput {
        LoopDefinitionInput {
            project_id: "repository-1".into(),
            name: "Reduce flaky tests".into(),
            objective: "Find the flakiest test.".into(),
            loop_type: "goal".into(),
            schedule: None,
            max_run_seconds: 7200,
        }
    }

    #[test]
    fn event_loops_cannot_be_created_even_by_a_direct_call() {
        let mut input = goal();
        input.loop_type = "event".into();
        assert!(
            validate(&input).is_err(),
            "Event is a disabled option in the interface and must not exist behind it",
        );
    }

    #[test]
    fn a_scheduled_loop_needs_a_resolvable_schedule() {
        let mut input = goal();
        input.loop_type = "scheduled".into();
        assert!(validate(&input).is_err(), "a schedule is required");
        input.schedule = Some(Schedule {
            local_time: "09:00".into(),
            weekdays: 0b111_1111,
            timezone: "Mars/Olympus".into(),
        });
        assert!(validate(&input).is_err(), "the zone must resolve");
        input.schedule = Some(Schedule {
            local_time: "09:00".into(),
            weekdays: 0b111_1111,
            timezone: "America/New_York".into(),
        });
        assert!(validate(&input).is_ok());
    }

    /// The interface offers a 24 hour limit and a daily schedule separately. Both
    /// together is a Loop that runs once and then silently never again.
    #[test]
    fn a_time_limit_that_outlasts_the_schedule_is_refused() {
        let mut input = goal();
        input.loop_type = "scheduled".into();
        input.schedule = Some(Schedule {
            local_time: "01:00".into(),
            weekdays: 0b111_1111,
            timezone: "UTC".into(),
        });
        input.max_run_seconds = 24 * 60 * 60;
        assert!(validate(&input).is_err());
        input.max_run_seconds = 2 * 60 * 60;
        assert!(validate(&input).is_ok());
    }

    #[test]
    fn a_goal_loop_may_not_carry_a_schedule() {
        let mut input = goal();
        input.schedule = Some(Schedule {
            local_time: "09:00".into(),
            weekdays: 1,
            timezone: "UTC".into(),
        });
        assert!(validate(&input).is_err());
    }

    /// Every command a person can reach has to establish the workspace, not
    /// just the account.
    ///
    /// This is a structural test on purpose. The boundary was originally
    /// enforced on the listing commands and forgotten on the nine that act on
    /// one Loop or one Run, which is exactly the mistake a reviewer cannot see
    /// by reading a diff. Adding a command that takes an id and forgets the
    /// guard now fails here instead of shipping.
    #[test]
    fn every_command_that_names_a_loop_or_a_run_checks_the_workspace() {
        let source = include_str!("commands.rs");
        let body = source
            .split_once("#[cfg(test)]")
            .map(|(body, _)| body)
            .unwrap_or(source);
        let mut checked = 0;
        for chunk in body.split("#[tauri::command").skip(1) {
            let signature_end = chunk.find(") -> ").unwrap_or(chunk.len());
            let (signature, rest) = chunk.split_at(signature_end);
            let name = signature
                .split("pub async fn ")
                .nth(1)
                .and_then(|tail| tail.split('(').next())
                .unwrap_or("<unknown>")
                .trim()
                .to_string();
            let names_a_thing = ["loop_id: String", "run_id: String", "target_id: String"]
                .iter()
                .any(|parameter| signature.contains(parameter));
            if !names_a_thing {
                continue;
            }
            checked += 1;
            assert!(
                rest.contains("session(&auth)"),
                "{name} must establish the workspace, not only the account",
            );
            let guarded = rest.contains("guard_loop(")
                || rest.contains("guard_run(")
                // The report command's authorization is one joined query that
                // includes the organization, which is stronger than a
                // separate check and must not be duplicated.
                || rest.contains("loop_report_sources(");
            assert!(guarded, "{name} must confirm the Loop or Run is in scope");
        }
        assert!(
            checked >= 9,
            "expected the id-taking commands to be found, saw {checked}",
        );
    }
}
