#[path = "dispatch_candidates.rs"]
mod dispatch_candidates;
#[path = "dispatch_curation.rs"]
mod dispatch_curation;
#[path = "dispatch_intake.rs"]
mod dispatch_intake;
#[path = "dispatch_memory_state.rs"]
mod dispatch_memory_state;
#[path = "dispatch_projects.rs"]
mod dispatch_projects;
#[path = "dispatch_sources.rs"]
mod dispatch_sources;
#[path = "dispatch_trajectories.rs"]
mod dispatch_trajectories;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::*;
use exec_memory_protocol::{Actor, MemoryDraft, SearchStep, Via};
use std::sync::Arc;

use crate::curation::CurationGates;
use crate::db::queries_events::list_events;
use crate::db::queries_evidence::{list_evidence, EvidenceOwner};
use crate::db::queries_feedback::{person_feedback, submit_feedback};
use crate::db::queries_memory::{get_memory, update_memory};
use crate::db::queries_overview::get_memory_overview;
use crate::db::queries_settings::{get_settings, update_settings};
use crate::db::DbHandle;
use crate::health::HealthTracker;
use crate::judge::gates::Gates;
use crate::search::agent::prepare as prepare_agent_search;
use crate::search::rerank::finish as finish_search_rerank;
use crate::search::searcher::{execute_search_v2, SearchOptions};

pub async fn dispatch_op(
    db: &Arc<DbHandle>,
    health: &Arc<HealthTracker>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    dispatch_op_with_runtime_gates(
        db,
        health,
        op,
        Arc::new(Gates::default()),
        Arc::new(CurationGates::default()),
    )
    .await
}

pub async fn dispatch_op_with_gates(
    db: &Arc<DbHandle>,
    health: &Arc<HealthTracker>,
    op: MemoryOp,
    gates: Arc<Gates>,
) -> Result<MemoryResult, MemoryProtocolError> {
    dispatch_op_with_runtime_gates(db, health, op, gates, Arc::new(CurationGates::default())).await
}

pub async fn dispatch_op_with_runtime_gates(
    db: &Arc<DbHandle>,
    health: &Arc<HealthTracker>,
    op: MemoryOp,
    gates: Arc<Gates>,
    curation_gates: Arc<CurationGates>,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::Health => Ok(MemoryResult::Health(health.get())),
        MemoryOp::Overview => {
            let h = health.get();
            let overview = db
                .with_read(move |conn| get_memory_overview(conn, h))
                .await?;
            Ok(MemoryResult::Overview(overview))
        }
        MemoryOp::Search {
            query,
            task,
            project_id,
            labels,
            status,
            include_global,
            limit,
            judge_model,
        } => {
            if judge_model.is_some() {
                let step = db
                    .with_write(move |conn| {
                        let options = SearchOptions {
                            query: &query,
                            task: task.as_deref(),
                            project_id: project_id.as_deref(),
                            labels: &labels,
                            status,
                            include_global,
                            limit,
                        };
                        prepare_agent_search(conn, &options, judge_model.as_deref(), &gates)
                    })
                    .await?;
                Ok(MemoryResult::SearchStep(step))
            } else {
                let page = db
                    .with_read(move |conn| {
                        execute_search_v2(
                            conn,
                            &SearchOptions {
                                query: &query,
                                task: task.as_deref(),
                                project_id: project_id.as_deref(),
                                labels: &labels,
                                status,
                                include_global,
                                limit,
                            },
                        )
                    })
                    .await?;
                Ok(MemoryResult::Search(page))
            }
        }
        MemoryOp::SearchFinish { state, result } => {
            let SearchStep::Done { page } = db
                .with_write(move |conn| finish_search_rerank(conn, state, result, &gates))
                .await?
            else {
                return Err(MemoryProtocolError::Internal(
                    "Search continuation requested another step".into(),
                ));
            };
            Ok(MemoryResult::SearchStep(SearchStep::Done { page }))
        }
        MemoryOp::ListProjects | MemoryOp::ObserveProject { .. } => {
            dispatch_projects::dispatch_project_op(db, op).await
        }
        MemoryOp::GetMemory {
            memory_id,
            project_id,
        } => {
            let pid = project_id.clone();
            let (mem, events, person_feedback, evidence) = db
                .with_read(move |conn| {
                    let mem = get_memory(conn, &memory_id, pid.as_deref())?;
                    let events = list_events(conn, &mem.id, 50)?;
                    let person_feedback = person_feedback(conn, &mem.id)?;
                    let evidence = list_evidence(conn, EvidenceOwner::Memory(&mem.id))?;
                    Ok((mem, events, person_feedback, evidence))
                })
                .await?;
            Ok(MemoryResult::GetMemory(MemoryDetail {
                memory: mem,
                evidence,
                events,
                person_feedback,
            }))
        }
        MemoryOp::UpdateMemory { memory_id, draft } => {
            let draft = MemoryDraft::tidy(draft).map_err(MemoryProtocolError::InvalidRequest)?;
            let mem = db
                .with_write(move |conn| {
                    update_memory(conn, &memory_id, &draft, &Actor::user(), Via::Ui)
                })
                .await?;
            Ok(MemoryResult::UpdateMemory(mem))
        }
        MemoryOp::ArchiveMemory { .. }
        | MemoryOp::RestoreMemory { .. }
        | MemoryOp::ListMemories { .. } => {
            dispatch_memory_state::dispatch_memory_state_op(db, op).await
        }
        MemoryOp::SubmitFeedback {
            memory_id,
            rating,
            note,
            authority,
        } => {
            db.with_write(move |conn| {
                submit_feedback(conn, &memory_id, rating, note.as_deref(), &authority)
            })
            .await?;
            Ok(MemoryResult::SubmitFeedback)
        }
        MemoryOp::IntakePrepare { .. } | MemoryOp::IntakeContinue { .. } => {
            dispatch_intake::dispatch_intake_op(db, op, gates).await
        }
        MemoryOp::CurationNext { .. }
        | MemoryOp::HasCurationWork
        | MemoryOp::CurationReport { .. }
        | MemoryOp::CurationHeartbeat { .. }
        | MemoryOp::MarkCompleted { .. }
        | MemoryOp::GetProcessingStatus { .. }
        | MemoryOp::ProcessChat { .. }
        | MemoryOp::RetryProcessing { .. }
        | MemoryOp::DismissJob { .. } => {
            dispatch_curation::dispatch_curation_op(db, curation_gates, op).await
        }
        MemoryOp::GetMemorySettings => {
            let settings = db.with_read(get_settings).await?;
            Ok(MemoryResult::MemorySettings(settings))
        }
        MemoryOp::UpdateMemorySettings { patch } => {
            let settings = db
                .with_write(move |conn| update_settings(conn, patch))
                .await?;
            Ok(MemoryResult::MemorySettings(settings))
        }
        MemoryOp::ListCandidates { .. }
        | MemoryOp::GetCandidate { .. }
        | MemoryOp::UpdateCandidate { .. }
        | MemoryOp::ApproveCandidate { .. }
        | MemoryOp::DismissCandidate { .. } => {
            dispatch_candidates::dispatch_candidate_op(db, op).await
        }
        MemoryOp::ListTrajectories { .. }
        | MemoryOp::GetTrajectory { .. }
        | MemoryOp::UpdateTrajectoryOutcome { .. } => {
            dispatch_trajectories::dispatch_trajectory_op(db, op).await
        }
        MemoryOp::ListSources
        | MemoryOp::ConfigureSource { .. }
        | MemoryOp::RefreshSource { .. }
        | MemoryOp::DeleteSourceData { .. }
        | MemoryOp::ConfigureSourceMcp { .. }
        | MemoryOp::StartSync { .. }
        | MemoryOp::CancelSync { .. }
        | MemoryOp::GetSyncStatus
        | MemoryOp::StartImport { .. }
        | MemoryOp::CancelImport { .. }
        | MemoryOp::GetImportStatus { .. } => dispatch_sources::dispatch_source_op(db, op).await,
        MemoryOp::StartReindex => {
            crate::operations::run_full_reindex(db).await?;
            Ok(MemoryResult::StartReindex)
        }
        MemoryOp::QueryLimits => Ok(MemoryResult::Limits(ProtocolLimits {
            max_batch_events: 100,
            max_string_bytes: 1_048_576,
            soft_quota_bytes: 500 * 1024 * 1024,
            hard_quota_bytes: 1024 * 1024 * 1024,
        })),
        MemoryOp::SubmitBatch { .. } => {
            crate::server::ingest::handle_ingest_req(db, None, op).await
        }
    }
}
