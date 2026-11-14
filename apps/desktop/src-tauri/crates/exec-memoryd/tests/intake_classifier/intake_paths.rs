use exec_memory_protocol::{Actor, IntakeStep, JudgeError, RememberOutcome, Via};
use exec_memoryd::intake::{intake_continue_with_gate, intake_prepare_with_gate};
use exec_memoryd::judge::gates::Gates;

use super::intake_classifier_support::{answer, answers, draft, needs_judge, seed};
use crate::support::memory_v2;

#[test]
fn classifier_handles_sensitive_match_relation_and_gateway_fallback() {
    let mut conn = memory_v2::migrated_database();
    let scope_id = memory_v2::project(&conn, "proj_classifier").project_id;
    let gates = Gates::default();
    let actor = Actor::agent(Some("codex".into()));
    let target_id = seed(&mut conn);

    let (state, request) = needs_judge(
        intake_prepare_with_gate(
            &mut conn,
            draft(
                &scope_id,
                "Package guidance",
                "Use pnpm before adding a dependency.",
            ),
            &actor,
            Via::Mcp,
            None,
            Some("provider:decide-v1"),
            &gates,
        )
        .unwrap(),
    );
    assert_eq!(request.rubric_id, "intake");
    let sensitive = intake_continue_with_gate(
        &mut conn,
        state,
        Ok(answers(&[("sensitive", answer(None, Some(0.9), &[]))])),
        &gates,
    )
    .unwrap();
    assert!(matches!(
        sensitive,
        IntakeStep::Done {
            outcome: RememberOutcome::Refused { .. }
        }
    ));

    let (state, _) = needs_judge(
        intake_prepare_with_gate(
            &mut conn,
            draft(
                &scope_id,
                "Install speed",
                "Use pnpm install after lockfile changes.",
            ),
            &actor,
            Via::Mcp,
            None,
            Some("provider:decide-v1"),
            &gates,
        )
        .unwrap(),
    );
    let created = intake_continue_with_gate(
        &mut conn,
        state,
        Ok(answers(&[
            ("sensitive", answer(None, Some(0.0), &[])),
            (
                "match",
                answer(Some("none"), None, &[("none", 0.96), (&target_id, 0.04)]),
            ),
            (
                "label",
                answer(Some("workflow"), None, &[("workflow", 0.9)]),
            ),
        ])),
        &gates,
    )
    .unwrap();
    assert!(matches!(
        created,
        IntakeStep::Done {
            outcome: RememberOutcome::Created { .. }
        }
    ));

    let (state, _) = needs_judge(
        intake_prepare_with_gate(
            &mut conn,
            draft(
                &scope_id,
                "Tool choice",
                "Use pnpm instead of npm for dependencies.",
            ),
            &actor,
            Via::Mcp,
            None,
            Some("provider:decide-v1"),
            &gates,
        )
        .unwrap(),
    );
    let (relation_state, relation_request) = needs_judge(
        intake_continue_with_gate(
            &mut conn,
            state,
            Ok(answers(&[
                ("sensitive", answer(None, Some(0.0), &[])),
                (
                    "match",
                    answer(
                        Some(&target_id),
                        None,
                        &[(target_id.as_str(), 0.9), ("none", 0.05)],
                    ),
                ),
            ])),
            &gates,
        )
        .unwrap(),
    );
    assert_eq!(relation_request.rubric_id, "relation");
    let confirmed = intake_continue_with_gate(
        &mut conn,
        relation_state,
        Ok(answers(&[(
            "relation",
            answer(Some("same"), None, &[("same", 0.9)]),
        )])),
        &gates,
    )
    .unwrap();
    assert_eq!(
        confirmed,
        IntakeStep::Done {
            outcome: RememberOutcome::Confirmed {
                memory_id: target_id
            }
        }
    );

    let (state, _) = needs_judge(
        intake_prepare_with_gate(
            &mut conn,
            draft(
                &scope_id,
                "Offline choice",
                "Use pnpm and keep the lockfile current.",
            ),
            &actor,
            Via::Mcp,
            None,
            Some("provider:decide-v1"),
            &gates,
        )
        .unwrap(),
    );
    let fallback =
        intake_continue_with_gate(&mut conn, state, Err(JudgeError::SignedOut), &gates).unwrap();
    assert!(matches!(
        fallback,
        IntakeStep::Done {
            outcome: RememberOutcome::NeedsDecision { .. }
        }
    ));
}
