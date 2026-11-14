//! An upgraded database still holds terminal writer routes. Loading settings
//! (no Settings screen involved) must yield routes the native writer can run,
//! without rewriting what is stored.

use exec_memoryd::db::queries_settings::get_settings;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

fn store(conn: &rusqlite::Connection, json: &str) {
    conn.execute(
        "INSERT INTO memory_settings(id, settings_json, updated_at) VALUES (1, ?1, 1)
         ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json",
        [json],
    )
    .unwrap();
}

#[test]
fn old_terminal_writer_routes_load_as_managed_with_caps_model_and_effort() {
    let conn = migrated_database();
    let stored = r#"{"version":1,"agent_session_write_cap":7,"lessons_per_day":3,
      "writer_route":{"candidates":[
        {"interface_mode":"terminal","harness_id":"terminal:curated:antigravity","model_id":"gem","model_effort":"high"},
        {"interface_mode":"terminal","harness_id":"terminal:curated:kimi_code","model_id":null,"model_effort":null}]}}"#;
    store(&conn, stored);

    let settings = get_settings(&conn).unwrap();

    assert_eq!(
        (settings.agent_session_write_cap, settings.lessons_per_day),
        (7, 3)
    );
    let route: Vec<_> = settings
        .writer_route
        .candidates
        .iter()
        .map(|c| {
            (
                c.interface_mode.as_str(),
                c.harness_id.as_str(),
                c.model_id.as_deref(),
                c.model_effort.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        route,
        [
            ("managed", "antigravity_cli", Some("gem"), Some("high")),
            ("managed", "kimi_code", None, None)
        ]
    );
    let raw: String = conn
        .query_row(
            "SELECT settings_json FROM memory_settings WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(raw, stored, "loading never rewrites stored data");
}

#[test]
fn retired_writers_keep_caps_and_use_the_default_writer() {
    let conn = migrated_database();
    store(
        &conn,
        r#"{"version":1,"agent_session_write_cap":9,"lessons_per_day":4,
        "writer_route":{"candidates":[
          {"interface_mode":"terminal","harness_id":"terminal:curated:command_code","model_id":null,"model_effort":null},
          {"interface_mode":"terminal","harness_id":"terminal:curated:qwen_code","model_id":null,"model_effort":null}]}}"#,
    );
    let settings = get_settings(&conn).unwrap();
    assert_eq!(
        (settings.agent_session_write_cap, settings.lessons_per_day),
        (9, 4)
    );
    assert_eq!(settings.writer_route.candidates.len(), 1);
    assert_eq!(settings.writer_route.candidates[0].harness_id, "pi");
    assert_eq!(
        settings.writer_route.candidates[0].interface_mode,
        "managed"
    );
}
