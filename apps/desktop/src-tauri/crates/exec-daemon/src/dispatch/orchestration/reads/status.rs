//! Small, tested status fragments for parent-facing orchestration reads.

use exec_domain::store::orchestration::{ActiveQuestion, ActiveQuestionState};
use serde_json::{json, Value};

pub(super) fn active_question(question: ActiveQuestion) -> Value {
    let answer_outcome_unknown = question.state == ActiveQuestionState::Answering;
    json!({
        "question_id": question.question_id,
        "expires_at_ms": question.expires_at_ms,
        "state": question.state,
        "answer_outcome_unknown": answer_outcome_unknown,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answering_question_discloses_that_delivery_may_be_unknown() {
        let value = active_question(ActiveQuestion {
            question_id: "question-1".to_string(),
            expires_at_ms: 42,
            state: ActiveQuestionState::Answering,
        });

        assert_eq!(value["state"], "answering");
        assert_eq!(value["answer_outcome_unknown"], true);
    }
}
