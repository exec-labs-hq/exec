use std::collections::HashMap;

use exec_domain::exec::plan::board::{
    PlanBoard, PlanBoardItem, PlanChecklistItem, PlanChecklistView, PlanFile,
};
use exec_domain::exec::review::view::{ReviewDigest, ReviewFindingView, ReviewReportView};
use exec_domain::loops::schedule::{Schedule, ScheduleState};
use exec_domain::loops::settings::{
    IsolationMode, LoopSettings, PauseSource, PlanPolicy, SchedulePause,
};
use exec_domain::orchestration::types::WorkerRole;
use exec_domain::reliability::{ServiceError, SuggestedActionKind};
use exec_domain::store::loops::LoopDefinition;
use exec_domain::store::notifications::{NotificationRecord, NotificationSummary};
use exec_domain::store::orchestration::{
    DelegationReceiptState, DelegationReceiptView, InterfaceMode, MutationCapability, RunView,
    WorkerLiveness, WorkerView,
};
use exec_domain::store::reviews::WorkspaceReviews;
use exec_domain::store::PublicUser;
use serde_json::{json, Value};

use crate::wire::WirePrincipal;

pub(super) fn core_domain_goldens() -> Value {
    let user = PublicUser {
        id: "user_e2e_1".into(),
        email: "ada@exec.test".into(),
        email_verified: true,
        display_name: "Ada Lovelace".into(),
        given_name: "Ada".into(),
        family_name: "Lovelace".into(),
        avatar_url: "https://example.com/ada.png".into(),
    };
    let principal = WirePrincipal {
        user_id: user.id.clone(),
        user: Some(user.clone()),
        organization_id: Some("org_acme123".into()),
        organization_role: Some("org:admin".into()),
    };
    let service_error = ServiceError::new(
        "unavailable",
        "Couldn't complete that action. Try again.",
        true,
    )
    .with_request_id("req-1")
    .with_action(SuggestedActionKind::Retry, "Try again");
    let loop_summary = LoopDefinition {
        loop_id: "loop-1".into(),
        repository_id: "repo-1".into(),
        repository_name: "exec-monorepo".into(),
        name: "Nightly Audit".into(),
        goal: "Audit test stability across workspaces.".into(),
        schedule: Some(Schedule {
            times: vec!["09:00".into()],
            weekdays: 0b001_1111,
            timezone: "America/Los_Angeles".into(),
        }),
        state: ScheduleState::Enabled,
        time_limit_seconds: 3600,
        next_due_at_ms: Some(1_760_000_000_000),
        version: 1,
        settings: LoopSettings {
            harness_id: Some("codex".into()),
            model_id: Some("gpt-5.2-codex".into()),
            effort: Some("high".into()),
            plan_policy: PlanPolicy::Agent,
            delete_workspace_on_achieved: true,
            isolation_mode: IsolationMode::ProjectWorktree,
            sandbox_profile: None,
        },
        plan_ref: Some("2026-10-16-audit-plan".into()),
        completed_at_ms: None,
        pause: Some(SchedulePause {
            source: PauseSource::System,
            reason: Some("needs_human".into()),
            pursuit_id: Some("pursuit-1".into()),
        }),
        latest_run_id: Some("run-1".into()),
        latest_run_phase: Some("needs_human".into()),
        latest_run_needs_human: true,
        latest_run_verdict: Some("continue".into()),
    };
    let plan_board = PlanBoard {
        project_name: "exec-monorepo".into(),
        items: vec![PlanBoardItem {
            folder: "EXE-1-audit-plan".into(),
            id: "EXE-1".into(),
            kind: "feature".into(),
            lane: "building".into(),
            invalid_reason: None,
            title: "Playwright Browser UI Integration".into(),
            summary: "End-to-end browser verification across desktop features.".into(),
            updated_at: "2026-10-16T12:00:00Z".into(),
            thread_id: Some("wt-main".into()),
            author_harness_id: Some("codex".into()),
            workspace_thread_id: Some("wt-main".into()),
            checklist_done: 1,
            checklist_total: 2,
            files: vec![PlanFile {
                name: "plan.md".into(),
                label: "Plan".into(),
                topic: None,
                kind: "feature".into(),
                status: Some("building".into()),
                revision: "rev-1".into(),
                checklist: Some(PlanChecklistView {
                    done: 1,
                    total: 2,
                    items: vec![
                        PlanChecklistItem {
                            id: "C1".into(),
                            text: "Boot auth harness".into(),
                            done: true,
                        },
                        PlanChecklistItem {
                            id: "C2".into(),
                            text: "Verify canvas sync".into(),
                            done: false,
                        },
                    ],
                }),
            }],
            latest_review: Some(ReviewDigest {
                id: "20261016-123000-ab12".into(),
                reviewed_at: "2026-10-16T12:30:00Z".into(),
                open_count: 1,
                total_count: 2,
            }),
        }],
        truncated: false,
    };
    let workspace_reviews = WorkspaceReviews {
        plan_folder: Some("EXE-1-audit-plan".into()),
        reports: vec![ReviewReportView {
            file: "20261016-123000-ab12.md".into(),
            id: "20261016-123000-ab12".into(),
            revision: "rev-1".into(),
            invalid_reason: None,
            plan_folder: Some("EXE-1-audit-plan".into()),
            reviewer: "Codex / GPT-5.2".into(),
            reviewed_at: "2026-10-16T12:30:00Z".into(),
            summary: "Checked boundary invariants.".into(),
            open_count: 1,
            findings: vec![ReviewFindingView {
                id: "R1".into(),
                severity: "high".into(),
                title: "Guard stale session epochs".into(),
                resolved: false,
                path: Some("src/index.ts".into()),
                line: Some(12),
            }],
        }],
    };
    let orchestration_thread = RunView {
        run_id: "orch-run-1".into(),
        thread_id: "wt-main".into(),
        parent_conversation_id: Some("conv-main".into()),
        personal_resources: Vec::new(),
        external_session_id: None,
        external_client_label: None,
        external_connection_state: None,
        parent_title: "Implement feature".into(),
        created_at_ms: 1_760_000_000_000,
        workers: vec![WorkerView {
            id: "worker-1".into(),
            parent_worker_id: None,
            role: WorkerRole::Worker,
            role_id: "role-implementer".into(),
            role_name: "Implementer".into(),
            planner: false,
            title: "Verify auth module".into(),
            mutation_capability: MutationCapability::Mutating,
            liveness: WorkerLiveness::Working,
            generation: 1,
            interface_mode: InterfaceMode::Managed,
            harness_id: Some("codex".into()),
            model_id: Some("gpt-5.2-codex".into()),
            model_effort: Some("high".into()),
            conversation_id: Some("conv-worker-1".into()),
            terminal_slot_id: None,
            last_activity: Some("Running unit tests".into()),
            latest_report: Some("All auth tests passed.".into()),
            latest_report_source: Some("explicit".into()),
            latest_report_revision: Some(1),
            personal_receipt: None,
            waiting_on: None,
            status_state: Some(WorkerLiveness::Working),
            headline: Some("Verifying session epochs".into()),
            task: Some("Audit auth transitions.".into()),
            last_event_at_ms: 1_760_000_010_000,
            started_at_ms: Some(1_760_000_001_000),
            ended_at_ms: None,
            may_have_mutated: true,
            failure_code: None,
            holds_write_lease: true,
            path: Some("/root/verify-auth".into()),
            isolation: "shared".into(),
            worktree_id: None,
            role_source: "builtin".into(),
            saved_role_id: None,
            open_questions: 0,
            promoted: false,
        }],
        receipts: vec![DelegationReceiptView {
            id: "receipt-1".into(),
            role_id: "role-implementer".into(),
            state: DelegationReceiptState::Started,
            worker_id: Some("worker-1".into()),
            queue_id: None,
            failure_code: None,
            failure_message: None,
            created_at_ms: 1_760_000_000_000,
            updated_at_ms: 1_760_000_001_000,
        }],
        wakes_paused_at_ms: None,
    };
    let mut open_by_source = HashMap::new();
    open_by_source.insert("loops".into(), 1);
    let notification_summary = NotificationSummary {
        unread: 1,
        open_by_source,
    };
    let notification_record = NotificationRecord {
        id: "notif-1".into(),
        shape: "alert".into(),
        source: "loops".into(),
        kind: "run_needs_human".into(),
        severity: "action".into(),
        subject_kind: "loop_run".into(),
        subject_id: "run-1".into(),
        group_key: Some("loop-1".into()),
        project_id: Some("repo-1".into()),
        reason_code: Some("agent_question".into()),
        params: "{\"loopId\":\"loop-1\",\"runId\":\"run-1\",\"loopName\":\"Nightly Audit\"}".into(),
        item_count: 1,
        occurred_at_ms: 1_760_000_000_000,
        resolved_at_ms: None,
        read_at_ms: None,
    };
    json!({
        "ServiceError": serde_json::to_value(service_error).unwrap(),
        "PublicUser": serde_json::to_value(user).unwrap(),
        "WirePrincipal": serde_json::to_value(principal).unwrap(),
        "LoopSummary": serde_json::to_value(loop_summary).unwrap(),
        "PlanBoardSnapshot": serde_json::to_value(plan_board).unwrap(),
        "WorkspaceReviewSnapshot": serde_json::to_value(workspace_reviews).unwrap(),
        "OrchestrationThreadContext": serde_json::to_value(orchestration_thread).unwrap(),
        "NotificationSummary": serde_json::to_value(notification_summary).unwrap(),
        "NotificationRecord": serde_json::to_value(notification_record).unwrap(),
    })
}
