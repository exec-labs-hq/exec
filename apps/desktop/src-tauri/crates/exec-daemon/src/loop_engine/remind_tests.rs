//! Reminding an agent that went quiet, and ending a Run that never reports.

use exec_domain::loops::brief::REMINDER;

use super::test_support::{add_queued_run, world, World};

fn running_with_turns(world: &World) -> String {
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    world.sessions.run_one_start();
    world.engine.pass();
    run
}

fn complete_turn(world: &World, ordinal: i64) {
    let conversation = world.run_text("run-1", "parent_conversation_id");
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,created_at)
               VALUES('item-{ordinal}','{conversation}','user-1',{ordinal},'user','user_message','human_provided',1);
             INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,terminal_state,created_at)
               VALUES('turn-{ordinal}','{conversation}','item-{ordinal}',{ordinal},'codex',1,'completed',1);"
        ))
        .unwrap();
}

#[test]
fn an_idle_agent_is_reminded_twice_and_then_the_run_ends_by_itself() {
    let world = world();
    let run = running_with_turns(&world);
    world.engine.remind();
    assert_eq!(
        world.effects.count("send_prompt"),
        1,
        "only the first message so far: no turn has finished"
    );
    complete_turn(&world, 1);
    world.engine.remind();
    assert_eq!(world.effects.count("send_prompt"), 2, "the first reminder");
    assert_eq!(world.run_text(&run, "reminder_count"), "1");
    world.engine.remind();
    assert_eq!(
        world.effects.count("send_prompt"),
        2,
        "waiting for the reminder's own turn"
    );
    complete_turn(&world, 2);
    world.engine.remind();
    assert_eq!(world.effects.count("send_prompt"), 3, "the second reminder");
    complete_turn(&world, 3);
    world.engine.remind();
    assert_eq!(
        world.run_text(&run, "phase||'|'||outcome||'|'||COALESCE(verdict,'none')"),
        "settled|succeeded|none"
    );
    let next: i64 = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM runs WHERE previous_run_id='run-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(next, 1, "the pursuit goes on with one stall counted");
    assert!(REMINDER.contains("loop_report"));
}

#[test]
fn a_worker_still_running_is_not_nagged_through_its_parent() {
    let world = world();
    let run = running_with_turns(&world);
    complete_turn(&world, 1);
    let (thread, conversation) = (
        world.run_text(&run, "thread_id"),
        world.run_text(&run, "parent_conversation_id"),
    );
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_run_id)
             VALUES('q1','user-1','{thread}','{conversation}','r','t','t',1,'{run}')"
        ))
        .unwrap();
    world.engine.remind();
    assert_eq!(world.effects.count("send_prompt"), 1);
    assert_eq!(world.run_text(&run, "reminder_count"), "0");
}

#[test]
fn a_reminder_that_could_not_be_sent_is_not_counted_and_is_tried_again() {
    let world = world();
    let run = running_with_turns(&world);
    complete_turn(&world, 1);
    world.effects.fail(
        "send_prompt",
        exec_domain::loops::failure::PauseCode::PromptUncertain,
        "agent not answering",
    );
    world.engine.remind();
    assert_eq!(world.run_text(&run, "reminder_count"), "0");
    *world.effects.fail_at.lock().unwrap() = None;
    world.engine.remind();
    assert_eq!(world.run_text(&run, "reminder_count"), "1");
}

#[test]
fn a_run_that_reported_is_never_reminded() {
    let world = world();
    let run = running_with_turns(&world);
    complete_turn(&world, 1);
    world
        .store
        .report_loop_run(&exec_domain::store::loops::ReportRequest {
            user_id: "user-1",
            run_id: &run,
            status: exec_domain::loops::verdict::Verdict::Achieved,
            summary: "Done.",
            report: None,
            now_ms: super::test_support::NOW,
            home: None,
        })
        .unwrap();
    world.engine.remind();
    assert_eq!(world.effects.count("send_prompt"), 1);
}
