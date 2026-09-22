use super::delivery_test_support::{fixture, NOW};
use super::*;

#[test]
fn a_question_answer_retries_by_identity_without_accepting_new_text() {
    let (store, admission) = fixture();
    let question = store
        .record_worker_question(
            QuestionInput {
                worker_id: &admission.worker_id,
                generation: admission.generation,
                request_id: "question-1",
                question: "Which branch should I inspect?",
            },
            NOW,
        )
        .unwrap();

    assert_eq!(
        store
            .claim_worker_question_answer(
                &admission.worker_id,
                admission.generation,
                &question.question_id,
                "feature/auth",
                NOW + 1,
            )
            .unwrap(),
        AnswerClaim::Claimed
    );
    let active = store
        .active_worker_question(&admission.worker_id, admission.generation)
        .unwrap()
        .expect("claimed question remains visible until delivery completes");
    assert_eq!(active.state, ActiveQuestionState::Answering);
    assert_eq!(
        store
            .claim_worker_question_answer(
                &admission.worker_id,
                admission.generation,
                &question.question_id,
                "feature/auth",
                NOW + 2,
            )
            .unwrap(),
        AnswerClaim::Retry
    );
    assert!(store
        .claim_worker_question_answer(
            &admission.worker_id,
            admission.generation,
            &question.question_id,
            "main",
            NOW + 2,
        )
        .is_err());
    assert!(store
        .complete_worker_question_answer(&question.question_id, NOW + 3)
        .unwrap());
    assert_eq!(
        store
            .claim_worker_question_answer(
                &admission.worker_id,
                admission.generation,
                &question.question_id,
                "feature/auth",
                NOW + 4,
            )
            .unwrap(),
        AnswerClaim::AlreadyAnswered
    );
}

#[test]
fn expiration_settles_pending_and_answering_questions() {
    let (store, admission) = fixture();
    let question = store
        .record_worker_question(
            QuestionInput {
                worker_id: &admission.worker_id,
                generation: admission.generation,
                request_id: "question-1",
                question: "Which branch should I inspect?",
            },
            NOW,
        )
        .unwrap();
    store
        .claim_worker_question_answer(
            &admission.worker_id,
            admission.generation,
            &question.question_id,
            "feature/auth",
            NOW + 1,
        )
        .unwrap();

    let expired = store
        .expire_worker_questions(NOW + QUESTION_TIMEOUT_MS)
        .unwrap();
    assert_eq!(expired.len(), 1);
    let scope = store
        .worker_scope("user-1", &admission.worker_id)
        .unwrap()
        .unwrap();
    assert_eq!(scope.attempt_state, "stopped");
}

#[test]
fn a_person_can_end_a_worker_with_an_uncertain_answer_without_waiting_a_day() {
    let (store, admission) = fixture();
    let question = store
        .record_worker_question(
            QuestionInput {
                worker_id: &admission.worker_id,
                generation: admission.generation,
                request_id: "question-1",
                question: "Which branch should I inspect?",
            },
            NOW,
        )
        .unwrap();
    store
        .claim_worker_question_answer(
            &admission.worker_id,
            admission.generation,
            &question.question_id,
            "feature/auth",
            NOW + 1,
        )
        .unwrap();

    assert!(store
        .cancel_worker_question(&admission.worker_id, admission.generation, NOW + 2)
        .unwrap());
    assert!(store
        .active_worker_question(&admission.worker_id, admission.generation)
        .unwrap()
        .is_none());
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM orchestration_worker_questions WHERE question_id=?1",
            [&question.question_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "cancelled");
}
