//! Reads the first admitted pursuit and its owned working Plan without edits.
use rusqlite::{params, Connection, OptionalExtension};

use super::super::super::db_error;
use crate::exec::plan::scan::read_plan_file;
use crate::exec::plan::{parse_folder_name, PlanDocument};
use crate::loops::plan_progress::{read_progress, PlanProgress};
use crate::loops::settings::{IsolationMode, LoopSettings, PlanPolicy};
use crate::sessions::spec::{AgentStartSpec, FrozenSpec};
use crate::store::loops::lineage::ROOT_PARENT_CONVERSATION;

const UNREADABLE: &str = "The admitted pursuit is unreadable.";
pub(super) type Plan = Option<(String, Option<PlanProgress>)>;

pub(super) struct View {
    pub goal: String,
    pub limit: Option<i64>,
    pub settings: LoopSettings,
    pub plan: Plan,
}

struct Facts {
    repository: String,
    thread: Option<String>,
    conversation: Option<String>,
    spec: Option<String>,
    brief: String,
    seconds: i64,
    current_brief: String,
    current_limit: Option<i64>,
    current_settings: LoopSettings,
    current_plan: Option<String>,
}

pub(super) fn view(db: &Connection, user: &str, run: &str) -> Result<View, String> {
    let facts = db
        .query_row(
            &format!("SELECT run.repository_id,COALESCE(run.thread_id,(SELECT s.thread_id FROM agent_start_requests s WHERE s.idempotency_key=('loop-run:'||run.id||':'||run.start_attempt) AND s.user_id=run.user_id AND s.closed_at_ms IS NULL AND s.stop_requested_at_ms IS NULL AND s.state<>'failed')),{ROOT},
            first.start_spec_json,first.brief_snapshot,first.max_run_seconds,
            lp.goal,lp.time_limit_seconds,lp.harness_id,lp.model_id,lp.effort,
            lp.plan_policy,lp.delete_workspace_on_achieved,lp.isolation_mode,lp.sandbox_profile,lp.plan_ref
         FROM runs run JOIN loops lp ON lp.id=run.loop_id AND lp.user_id=run.user_id
         JOIN repositories repo ON repo.id=run.repository_id AND repo.id=lp.repository_id
           AND repo.user_id=run.user_id AND repo.deleted_at IS NULL
         JOIN runs first ON first.loop_id=run.loop_id AND first.user_id=run.user_id
           AND first.repository_id=run.repository_id AND first.pursuit_id=run.pursuit_id
         WHERE run.id=?1 AND run.user_id=?2 AND run.pursuit_id IS NOT NULL
         ORDER BY first.attempt_no ASC LIMIT 1", ROOT = ROOT_PARENT_CONVERSATION),
            params![run, user],
            |row| {
                Ok(Facts {
                    repository: row.get(0)?,
                    thread: row.get(1)?,
                    conversation: row.get(2)?,
                    spec: row.get(3)?,
                    brief: row.get(4)?,
                    seconds: row.get(5)?,
                    current_brief: row.get(6)?,
                    current_limit: row.get(7)?,
                    current_settings: super::super::schedule::settings_from_row(row, 8)?,
                    current_plan: row.get(15)?,
                })
            },
        )
        .map_err(db_error)?;
    let (goal, limit, settings, folder, legacy) = match facts.spec.as_deref() {
        Some(json) => {
            let spec = FrozenSpec::parse(json).map_err(|_| UNREADABLE)?;
            spec.validate().map_err(|_| UNREADABLE)?;
            if spec.repository_id != facts.repository
                || facts.brief.trim().is_empty()
                || facts.seconds < 1
            {
                return Err(UNREADABLE.into());
            }
            let policy = single_tag(&spec, "plan-policy:")?
                .and_then(PlanPolicy::parse)
                .ok_or(UNREADABLE)?;
            let folder = single_tag(&spec, "plan:")?.map(str::to_owned);
            if policy == PlanPolicy::Agent && folder.is_some() {
                return Err(UNREADABLE.into());
            }
            let cleanup = match single_tag(&spec, "archive-achieved:")? {
                Some("true") => true,
                Some("false") => false,
                _ => return Err(UNREADABLE.into()),
            };
            let (isolation_mode, sandbox_profile) = match &spec.isolation {
                Some(iso) => (iso.mode, Some(iso.profile.clone())),
                None => (IsolationMode::ProjectWorktree, None),
            };
            let settings = LoopSettings {
                harness_id: Some(spec.harness_id),
                model_id: spec.model_id,
                effort: spec.effort,
                plan_policy: policy,
                delete_workspace_on_achieved: cleanup,
                isolation_mode,
                sandbox_profile,
            };
            settings.validate().map_err(|_| UNREADABLE)?;
            // The brief is already the exact admitted goal and instructions. It
            // is not split on headings that can also occur in a person's goal.
            (
                facts.brief.clone(),
                Some(facts.seconds),
                settings,
                folder,
                false,
            )
        }
        None => (
            facts.current_brief.clone(),
            facts.current_limit,
            facts.current_settings.clone(),
            facts.current_plan.clone(),
            true,
        ),
    };
    let plan = plan(db, user, &facts, &settings, folder, legacy)?;
    Ok(View {
        goal,
        limit,
        settings,
        plan,
    })
}

fn single_tag<'a>(spec: &'a AgentStartSpec, prefix: &str) -> Result<Option<&'a str>, String> {
    let mut values = spec.tags.iter().filter_map(|tag| tag.strip_prefix(prefix));
    let first = values.next();
    if values.next().is_some() {
        return Err(UNREADABLE.into());
    }
    Ok(first)
}

fn plan(
    db: &Connection,
    user: &str,
    facts: &Facts,
    settings: &LoopSettings,
    folder: Option<String>,
    legacy: bool,
) -> Result<Plan, String> {
    let Some(thread) = facts.thread.as_deref() else {
        return Ok(None);
    };
    let worktree: Option<String> = db.query_row(
        "SELECT worktree_path FROM threads WHERE id=?1 AND user_id=?2 AND repository_id=?3 AND deleted_at IS NULL",
        params![thread,user,facts.repository],|row|row.get(0),
    ).optional().map_err(db_error)?;
    let Some(worktree) = worktree else {
        return Ok(None);
    };
    let folder = match folder {
        Some(folder) => Some(folder),
        None if legacy || settings.plan_policy == PlanPolicy::Agent => db.query_row(
            "SELECT plan.plan_folder FROM plan_sessions plan
             JOIN conversations conv ON conv.id=plan.conversation_id AND conv.user_id=plan.user_id AND conv.thread_id=plan.thread_id
             WHERE plan.thread_id=?1 AND plan.user_id=?2 AND plan.repository_id=?3
               AND (?4 OR plan.conversation_id=?5) ORDER BY plan.created_at_ms DESC LIMIT 1",
            params![thread,user,facts.repository,legacy,facts.conversation],|row|row.get(0),
        ).optional().map_err(db_error)?,
        None => None,
    };
    let Some(folder) = folder else {
        return Ok(None);
    };
    parse_folder_name(&folder).map_err(|_| UNREADABLE)?;
    let progress = crate::exec::plan::provision::existing(std::path::Path::new(&worktree), &folder)
        .ok()
        .flatten()
        .and_then(|directory| {
            let text = read_plan_file(&directory, "plan.md").ok()?;
            PlanDocument::parse(&folder, "plan.md", &text).ok()?;
            read_progress(&directory)
        });
    Ok(Some((folder, progress)))
}

pub(super) fn cut(text: String, limit: usize) -> String {
    if text.len() <= limit {
        return text;
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}
