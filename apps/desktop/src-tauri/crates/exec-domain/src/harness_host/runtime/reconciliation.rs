//! Native session reconciliation and pasted-text prompt projection.

use super::*;

pub fn schedule_native_reconciliation(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
) {
    tokio::spawn(async move {
        let candidate_store = runtime.store.clone();
        let candidate_user_id = user_id.clone();
        let candidate_conversation_id = conversation_id.clone();
        let turns = run_ledger(move || {
            candidate_store
                .turns_needing_native_reconciliation(&candidate_user_id, &candidate_conversation_id)
        })
        .await;
        let Ok(turns) = turns else {
            return;
        };
        for turn_id in turns {
            let begin_store = runtime.store.clone();
            let begin_user_id = user_id.clone();
            let begin_conversation_id = conversation_id.clone();
            let begin_turn_id = turn_id.clone();
            let Ok(plan) = run_ledger(move || {
                begin_store.begin_native_reconciliation(
                    &begin_user_id,
                    &begin_conversation_id,
                    &begin_turn_id,
                )
            })
            .await
            else {
                continue;
            };
            let succeeded = runtime
                .clone()
                .request(
                    user_id.clone(),
                    HarnessRequest::SessionReconcileRequest(SessionReconcileRequest {
                        exec_turn_id: turn_id.clone(),
                        native_turn_id: plan.native_turn_id,
                        op: "session.reconcile".into(),
                        reason: SessionReconcileRequestReason::HostRestart,
                        session_id: conversation_id.clone(),
                    }),
                )
                .await
                .is_ok();
            let finish_store = runtime.store.clone();
            let finish_turn_id = turn_id.clone();
            if run_ledger(move || {
                finish_store.finish_native_reconciliation(&finish_turn_id, succeeded)
            })
            .await
            .is_err()
            {
                return;
            }
            if !succeeded {
                let fail_store = runtime.store.clone();
                let fail_conv_id = conversation_id.clone();
                let fail_turn_id = turn_id.clone();
                let _ = run_ledger(move || {
                    fail_store.fail_host_turn(
                        &fail_conv_id,
                        Some(&fail_turn_id),
                        crate::store::ledger::QuarantineDiagnostic {
                            category: "native_reconciliation_failed",
                            event_id: None,
                            detail: None,
                        },
                        chrono::Utc::now().timestamp(),
                    )
                })
                .await;
                emit_persistence_failure(
                    runtime.events.as_ref(),
                    &conversation_id,
                    Some(turn_id),
                    "native_reconciliation",
                    "session",
                );
            }
        }
    });
}

/// Add private paths for pasted-text files to the harness-only request.
///
/// The durable transcript deliberately receives the renderer's display text
/// instead, so it contains `Pasted text.txt` and never an app-private path.
pub fn text_with_pasted_attachment_paths(text: String, artifacts: &[PastedTextArtifact]) -> String {
    if artifacts.is_empty() {
        return text;
    }
    let heading = if artifacts.len() == 1 {
        "Attached 1 pasted text file:"
    } else {
        "Attached pasted text files:"
    };
    let paths = artifacts
        .iter()
        .map(|artifact| artifact.artifact.storage_path.to_string_lossy())
        .collect::<Vec<_>>();
    let references = format!(
        "{heading}\n{}",
        paths
            .iter()
            .map(|path| path.as_ref())
            .collect::<Vec<_>>()
            .join("\n")
    );
    if text.trim().is_empty() {
        references
    } else {
        format!("{references}\n\n{text}")
    }
}
