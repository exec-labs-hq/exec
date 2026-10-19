//! The Processing screen reads chats from the chats themselves and background
//! work from the queue, so neither depends on queue retention.
use exec_memory_protocol::{
    ChatProcessingState as State, ProcessingKind, ProcessingState, ProcessingStatus,
};
use exec_memoryd::db::queries_processing::get_processing_status;
use exec_memoryd::db::queries_source::upsert_source;
use exec_memoryd::db::queries_trajectory::{get_trajectory, list_trajectories, TrajectoryFilter};
use exec_memoryd::db::run_migrations;
use rusqlite::{params, Connection};

fn database() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn chat(conn: &Connection, id: &str, project: &str) {
    conn.execute(
        "INSERT INTO trajectories(id,os_user_namespace,harness_id,native_session_id,project_id,
          workspace_path_hash,started_at,last_event_at,outcome,coverage,title)
         VALUES(?1,'user','codex',?2,?3,'hash',1,1,'unknown','full',?1)",
        params![id, format!("native-{id}"), project],
    )
    .unwrap();
}

fn job(conn: &Connection, id: &str, chat: &str, status: &str, updated: i64) {
    conn.execute(
        "INSERT INTO sync_queue(id,work_kind,subject_id,reason,status,created_at,updated_at)
         VALUES(?1,'curate_trajectory',?2,'test',?3,?4,?4)",
        params![id, chat, status, updated],
    )
    .unwrap();
}

fn hold(conn: &Connection, chat: &str, kind: &str, code: &str) {
    conn.execute(
        "UPDATE trajectories SET processing_hold=?2, processing_hold_code=?3, processing_hold_at=5 WHERE id=?1",
        params![chat, kind, code],
    )
    .unwrap();
}

fn states(status: &ProcessingStatus) -> Vec<(&str, State)> {
    status
        .chats
        .iter()
        .map(|c| (c.processing.trajectory_id.as_str(), c.processing.state))
        .collect()
}

#[test]
fn import_work_is_named_after_its_agent() {
    let mut conn = database();
    let source = upsert_source(
        &mut conn,
        "claude_code",
        "local_file",
        "fp",
        true,
        "tools_and_output",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO sync_queue(id,work_kind,source_id,reason,status,created_at,updated_at)
         VALUES('work-1','reconcile_source',?1,'source_refresh','queued',100,100)",
        [source],
    )
    .unwrap();
    let item = &get_processing_status(&conn, None).unwrap().background[0];
    assert_eq!(
        (item.kind, item.state),
        (ProcessingKind::Source, ProcessingState::Queued)
    );
    assert_eq!(item.title, "Claude Code");
    assert_eq!(item.harness_id.as_deref(), Some("claude_code"));
}

#[test]
fn background_work_is_capped_and_shown_under_every_project() {
    let conn = database();
    for index in 0..105 {
        conn.execute(
            "INSERT INTO sync_queue(id,work_kind,reason,status,created_at,updated_at)
             VALUES(?1,'reindex','test','queued',?2,?2)",
            params![format!("work-{index}"), index],
        )
        .unwrap();
    }
    for project in [None, Some("project")] {
        assert_eq!(
            get_processing_status(&conn, project)
                .unwrap()
                .background
                .len(),
            100
        );
    }
}

#[test]
fn a_newer_completion_hides_older_import_failures() {
    let mut conn = database();
    let source = upsert_source(
        &mut conn,
        "codex",
        "local_file",
        "fp",
        true,
        "tools_and_output",
    )
    .unwrap();
    for (id, created) in [("old", 1), ("new", 2)] {
        conn.execute(
            "INSERT INTO sync_queue(id,work_kind,source_id,reason,status,created_at,updated_at)
             VALUES(?1,'reconcile_source',?2,'test','failed',?3,?3)",
            params![id, source, created],
        )
        .unwrap();
    }
    let status = get_processing_status(&conn, None).unwrap();
    assert_eq!(status.background.len(), 1, "one current attempt per source");
    assert_eq!(status.background[0].id, "new");
    conn.execute("UPDATE sync_queue SET status='complete' WHERE id='new'", [])
        .unwrap();
    assert!(get_processing_status(&conn, None)
        .unwrap()
        .background
        .is_empty());
}

#[test]
fn chats_are_identified_by_their_session_without_reading_their_history() {
    let conn = database();
    chat(&conn, "a", "project");
    job(&conn, "job", "a", "queued", 1);
    let listed = &get_processing_status(&conn, None).unwrap().chats[0];
    assert_eq!(listed.native_session_id, "native-a");
    assert_eq!(listed.harness_id, "codex");
    assert_eq!(listed.processing.state, State::Waiting);
}

#[test]
fn chats_are_scoped_to_the_project_and_attention_comes_first() {
    let conn = database();
    for (id, project) in [
        ("waits", "p"),
        ("fails", "p"),
        ("runs", "p"),
        ("elsewhere", "q"),
    ] {
        chat(&conn, id, project);
    }
    job(&conn, "j1", "waits", "queued", 3);
    job(&conn, "j2", "runs", "running", 2);
    job(&conn, "j3", "elsewhere", "queued", 1);
    hold(&conn, "fails", "failed", "bad_output");
    let status = get_processing_status(&conn, Some("p")).unwrap();
    assert_eq!(
        states(&status),
        [
            ("fails", State::CouldntFinish),
            ("runs", State::Processing),
            ("waits", State::Waiting)
        ]
    );
    assert_eq!(get_processing_status(&conn, None).unwrap().chats.len(), 4);
}

#[test]
fn a_failure_stays_visible_after_the_queue_forgets_its_attempt() {
    let conn = database();
    chat(&conn, "a", "p");
    job(&conn, "gone", "a", "failed", 1);
    hold(&conn, "a", "failed", "bad_output");
    conn.execute("DELETE FROM sync_queue", []).unwrap();
    assert_eq!(
        states(&get_processing_status(&conn, None).unwrap()),
        [("a", State::CouldntFinish)]
    );
}

#[test]
fn a_skipped_chat_leaves_the_list_but_stays_skipped() {
    let conn = database();
    chat(&conn, "a", "p");
    hold(&conn, "a", "skipped", "");
    assert!(get_processing_status(&conn, None).unwrap().chats.is_empty());
    let (page, _) = list_trajectories(&conn, &TrajectoryFilter::default(), 10, None).unwrap();
    assert_eq!(page[0].processing.as_ref().unwrap().state, State::Skipped);
}

#[test]
fn chats_past_the_display_cap_are_counted_not_lost() {
    let conn = database();
    for index in 0..103 {
        chat(&conn, &format!("c{index:03}"), "p");
        job(
            &conn,
            &format!("j{index:03}"),
            &format!("c{index:03}"),
            "queued",
            index,
        );
    }
    let status = get_processing_status(&conn, None).unwrap();
    assert_eq!((status.chats.len(), status.more_chats), (100, 3));
}

#[test]
fn chats_waiting_for_the_schedule_follow_queued_work_and_leave_when_held() {
    let conn = database();
    chat(&conn, "queued", "p");
    job(&conn, "job", "queued", "queued", 1);
    chat(&conn, "a", "p");
    chat(&conn, "b", "q");
    let listed = |project| -> Vec<String> {
        get_processing_status(&conn, project)
            .unwrap()
            .chats
            .into_iter()
            .map(|chat| chat.processing.trajectory_id)
            .collect()
    };
    assert_eq!(listed(None).len(), 3);
    assert_eq!(listed(None)[0], "queued", "queued work comes first");
    assert_eq!(listed(Some("p")).len(), 2);
    assert!(listed(Some("other")).is_empty());
    hold(&conn, "a", "skipped", "");
    assert_eq!(listed(Some("p")), ["queued"]);
    exec_memoryd::curation::holds::clear(&conn, "a").unwrap();
    assert_eq!(listed(Some("p")).len(), 2);
}

#[test]
fn waiting_chats_fill_only_the_room_queued_work_leaves_and_the_rest_are_counted() {
    let conn = database();
    for index in 0..98 {
        chat(&conn, &format!("c{index:03}"), "p");
        job(
            &conn,
            &format!("j{index:03}"),
            &format!("c{index:03}"),
            "queued",
            index,
        );
    }
    for index in 0..5 {
        chat(&conn, &format!("w{index}"), "p");
    }
    let status = get_processing_status(&conn, None).unwrap();
    assert_eq!((status.chats.len(), status.more_chats), (100, 3));
}

#[test]
fn recently_finished_chats_come_newest_first_and_skip_those_running_again() {
    let conn = database();
    for (id, finished) in [("old", 10), ("new", 30), ("again", 20)] {
        chat(&conn, id, "p");
        conn.execute(
            "UPDATE trajectories SET judged_at=?2, judgement_json='{\"suggested\":2}' WHERE id=?1",
            params![id, finished],
        )
        .unwrap();
    }
    job(&conn, "rerun", "again", "queued", 40);
    let status = get_processing_status(&conn, None).unwrap();
    let recent: Vec<_> = status
        .recent
        .iter()
        .map(|c| c.processing.trajectory_id.as_str())
        .collect();
    assert_eq!(recent, ["new", "old"]);
    assert_eq!(
        status.chats.len(),
        1,
        "judged chats are not listed as waiting even when judged_fingerprint is null"
    );
    assert_eq!(
        status.recent[0]
            .processing
            .result
            .as_ref()
            .unwrap()
            .suggested,
        2
    );
}

#[test]
fn a_chat_page_carries_each_chats_processing_state() {
    let conn = database();
    chat(&conn, "a", "p");
    chat(&conn, "b", "p");
    job(&conn, "job", "a", "running", 1);
    let (page, _) = list_trajectories(&conn, &TrajectoryFilter::default(), 10, None).unwrap();
    let state = |id: &str| {
        page.iter()
            .find(|t| t.id == id)
            .unwrap()
            .processing
            .as_ref()
            .unwrap()
            .state
    };
    assert_eq!(
        (state("a"), state("b")),
        (State::Processing, State::Waiting)
    );
    assert_eq!(
        get_trajectory(&conn, "a")
            .unwrap()
            .processing
            .unwrap()
            .state,
        State::Processing
    );
}
