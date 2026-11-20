use super::*;

#[tokio::test]
async fn changing_bot_instructions_never_changes_the_saved_question_or_reexecutes_a_completed_send()
{
    let f = fixture(false);
    f.runtime
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';
         UPDATE conversations SET purpose='personal',title='Research',title_source='user',
             bot_description='Cite evidence.' WHERE id='conversation-1';",
        )
        .unwrap();
    send(&f, input()).await.unwrap();
    complete_first_turn(&f);
    let patch =
        serde_json::from_value(serde_json::json!({"description":"Prefer the official source."}))
            .unwrap();
    f.runtime
        .store
        .update_personal_identity("user-1", "conversation-1", patch)
        .unwrap();
    send(&f, input()).await.unwrap();
    assert_eq!(
        f.count.load(Ordering::SeqCst),
        1,
        "profile edits cannot change a send's caller-owned identity"
    );
    let (question, name): (String, String) = f
        .runtime
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT text_content,(SELECT title FROM conversations WHERE id='conversation-1') \
         FROM conversation_items WHERE conversation_id='conversation-1' AND kind='user_message'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(question, "Fix the audio issue");
    assert_eq!(
        name, "Research",
        "a message cannot replace the explicitly configured bot name"
    );
}
