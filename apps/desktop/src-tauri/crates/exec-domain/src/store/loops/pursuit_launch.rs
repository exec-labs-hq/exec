use super::super::runs::RunRecord;
use super::pursuit::{workspace_title, FirstRun, StartableLoop};
use super::run_insert::{insert_run, NewRun};
use crate::loops::brief::{build_brief, BriefContext, GUIDE_SKILL};
use crate::loops::settings::{IsolationMode, PlanPolicy, DEFAULT_SANDBOX_PROFILE};
use crate::sessions::spec::{AgentStartSpec, FrozenSpec, RunIsolationSpec, Workspace};
use rusqlite::Transaction;

/// What every Run of a Loop is launched with, frozen so it can be replayed exactly.
pub(super) fn launch_spec(
    schedule: &StartableLoop,
    run_id: &str,
    workspace: Workspace,
    planning_request: Option<String>,
    prompt: &str,
    isolation_mode: IsolationMode,
    sandbox_profile: Option<&str>,
) -> Result<FrozenSpec, String> {
    let harness_id = schedule
        .settings
        .harness_id
        .clone()
        .ok_or_else(|| "Loop has no agent.".to_string())?;
    let mut tags = vec![
        format!("loop:{}", schedule.loop_id),
        format!("run:{run_id}"),
        format!("plan-policy:{}", schedule.settings.plan_policy.as_str()),
        format!(
            "archive-achieved:{}",
            schedule.settings.delete_workspace_on_achieved
        ),
        format!("scheduled:{}", schedule.schedule.is_some()),
    ];
    if let Some(folder) = &schedule.plan_ref {
        tags.push(format!("plan:{folder}"));
    }
    let mut requires = vec!["exec_mcp".to_string(), format!("skill:{GUIDE_SKILL}")];
    let isolation = match isolation_mode {
        IsolationMode::ProjectWorktree => None,
        IsolationMode::SandboxPerRun => {
            let profile = sandbox_profile
                .unwrap_or(DEFAULT_SANDBOX_PROFILE)
                .to_string();
            requires.push(format!("sandbox:{profile}"));
            Some(RunIsolationSpec {
                mode: IsolationMode::SandboxPerRun,
                profile,
                run_id: Some(run_id.to_string()),
            })
        }
    };
    AgentStartSpec {
        repository_id: schedule.repository_id.clone(),
        workspace,
        harness_id,
        model_id: schedule.settings.model_id.clone(),
        effort: schedule.settings.effort.clone(),
        prompt: prompt.to_string(),
        planning_request,
        requires,
        tags,
        isolation,
    }
    .freeze()
    .map_err(|_| "Loop settings are not valid.".to_string())
}

/// Insert Run 1 of a pursuit and its job, frozen and queued.
pub(super) fn insert_first_run(
    transaction: &Transaction<'_>,
    request: &FirstRun<'_>,
) -> Result<RunRecord, String> {
    let schedule = request.schedule;
    let (workspace, planning, continuing) = match request.resume.as_ref().and_then(|r| r.thread_id)
    {
        Some(thread_id) => (
            Workspace::Existing {
                thread_id: thread_id.to_string(),
            },
            None,
            true,
        ),
        None => (
            Workspace::New {
                title: workspace_title(
                    schedule,
                    request.scheduled_for_ms.unwrap_or(request.now_ms),
                ),
            },
            (schedule.settings.plan_policy == PlanPolicy::Agent).then(|| schedule.goal.clone()),
            false,
        ),
    };
    let mut brief = build_brief(
        &schedule.goal,
        &BriefContext {
            previous_summary: request.resume.as_ref().map(|r| r.previous_summary),
            person_message: request.resume.as_ref().and_then(|r| r.message),
            continuing,
        },
    );
    if let Some(folder) = &schedule.plan_ref {
        brief.push_str(&format!("\nUse the existing plan at .exec/plans/{folder}/plan.md. Keep that plan current and verify its status is done before reporting achieved.\n"));
    }
    let (isolation_mode, sandbox_profile) = match &request.resume {
        Some(resume) => (resume.isolation_mode, resume.sandbox_profile),
        None => (
            schedule.settings.isolation_mode,
            schedule.settings.effective_sandbox_profile(),
        ),
    };
    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    let spec = launch_spec(
        schedule,
        &run_id,
        workspace,
        planning,
        &brief,
        isolation_mode,
        sandbox_profile,
    )?;
    insert_run(
        transaction,
        &NewRun {
            run_id: &run_id,
            loop_id: &schedule.loop_id,
            loop_version: schedule.version,
            user_id: &schedule.user_id,
            organization_id: &schedule.organization_id,
            repository_id: &schedule.repository_id,
            trigger: request.trigger,
            activation_key: request.activation_key,
            scheduled_for_ms: request.scheduled_for_ms,
            thread_id: request.resume.as_ref().and_then(|r| r.thread_id),
            brief: &brief,
            deadline_at_ms: request.deadline_at_ms,
            now_ms: request.now_ms,
            pursuit_id: &run_id,
            resumes_pursuit_id: request.resume.as_ref().map(|r| r.pursuit_id),
            previous_run_id: request.resume.as_ref().map(|r| r.previous_run_id),
            isolation_mode,
            sandbox_profile,
            spec: &spec,
        },
    )
}
