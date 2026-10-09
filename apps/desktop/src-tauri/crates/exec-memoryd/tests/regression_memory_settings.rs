//! T6: local Memory settings keep safe defaults and persist only valid changes.

use std::sync::Arc;

use exec_memory_protocol::responses::MemoryResult;
use exec_memory_protocol::{MemoryOp, MemorySettings, SettingsPatch};
use exec_memoryd::db::queries_settings::{get_settings, update_settings};
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use tempfile::tempdir;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

#[test]
fn settings_default_then_persist_valid_patch_without_accepting_invalid_values() {
    let mut conn = migrated_database();

    assert_eq!(get_settings(&conn).unwrap(), MemorySettings::default());

    let saved = update_settings(
        &mut conn,
        SettingsPatch {
            agent_session_write_cap: Some(25),
            lessons_per_day: Some(5),
            writer_route: None,
        },
    )
    .unwrap();
    assert_eq!(
        (saved.agent_session_write_cap, saved.lessons_per_day),
        (25, 5)
    );
    assert_eq!(get_settings(&conn).unwrap(), saved);

    let invalid = update_settings(
        &mut conn,
        SettingsPatch {
            agent_session_write_cap: Some(51),
            ..Default::default()
        },
    );
    assert!(invalid.is_err());
    assert_eq!(get_settings(&conn).unwrap(), saved);
}

#[test]
fn settings_ignore_unknown_json_fields_and_restore_missing_fields_to_defaults() {
    let conn = migrated_database();
    conn.execute(
        "INSERT INTO memory_settings(id, settings_json, updated_at) VALUES (1, ?1, 1)",
        [r#"{"version":1,"lessons_per_day":25,"future_field":true}"#],
    )
    .unwrap();

    let settings = get_settings(&conn).unwrap();
    assert_eq!(settings.lessons_per_day, 25);
    assert_eq!(settings.agent_session_write_cap, 10);
    assert_eq!(
        settings.writer_route,
        MemorySettings::default().writer_route
    );
}

#[test]
fn legacy_writer_route_resets_without_losing_save_limits() {
    let conn = migrated_database();
    let mut legacy = MemorySettings {
        agent_session_write_cap: 25,
        lessons_per_day: 5,
        ..Default::default()
    };
    legacy.writer_route.candidates[0].harness_id = "unsupported_agent".into();
    conn.execute(
        "INSERT INTO memory_settings(id, settings_json, updated_at) VALUES (1, ?1, 1)",
        [serde_json::to_string(&legacy).unwrap()],
    )
    .unwrap();

    let settings = get_settings(&conn).unwrap();
    assert_eq!(
        (settings.agent_session_write_cap, settings.lessons_per_day),
        (25, 5)
    );
    assert_eq!(
        settings.writer_route,
        MemorySettings::default().writer_route
    );
}

#[tokio::test]
async fn settings_socket_operations_return_defaults_and_the_confirmed_patch() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        Ok(())
    })
    .await
    .unwrap();
    let health = Arc::new(HealthTracker::new());

    let defaulted = dispatch_op(&db, &health, MemoryOp::GetMemorySettings)
        .await
        .unwrap();
    assert!(matches!(
        defaulted,
        MemoryResult::MemorySettings(ref settings) if settings == &MemorySettings::default()
    ));

    let updated = dispatch_op(
        &db,
        &health,
        MemoryOp::UpdateMemorySettings {
            patch: SettingsPatch {
                lessons_per_day: Some(25),
                ..Default::default()
            },
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        updated,
        MemoryResult::MemorySettings(ref settings) if settings.lessons_per_day == 25
    ));
}

use memory_v2::configure_persisted as run_migrations;
