use super::super::registry;
use super::{migrate, BrowserStore, Connection};

const PROFILE_SQL: &str = include_str!("profile_v1.sql");
const REGISTRY_SQL: &str = include_str!("registry_v1.sql");

#[test]
fn upgrades_version_3_without_losing_login_keys_or_the_imported_profile() {
    let connection = Connection::open_in_memory().unwrap();
    connection.execute_batch(PROFILE_SQL).unwrap();
    connection
        .execute_batch(
            "ALTER TABLE logins ADD COLUMN created_ms INTEGER NOT NULL;
             ALTER TABLE imported_profile ADD COLUMN browser TEXT NOT NULL;
             PRAGMA user_version = 3;
             INSERT INTO logins VALUES ('keychain-id', 'https://example.com', 'ada', 5, 2);
             INSERT INTO imported_profile VALUES (1, 'Ada', NULL, NULL, 7, 'Google Chrome');",
        )
        .unwrap();

    for _ in 0..2 {
        migrate(&connection).unwrap();
    }
    for (table, column) in [("logins", "created_ms"), ("imported_profile", "browser")] {
        let present: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
                [table, column],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!present, "{table}.{column} is unused");
    }
    let login = connection
        .query_row("SELECT id, last_used_ms FROM logins", [], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .unwrap();
    let imported = connection
        .query_row(
            "SELECT name, imported_ms FROM imported_profile",
            [],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .unwrap();
    assert_eq!(login, ("keychain-id".into(), 5));
    assert_eq!(imported, ("Ada".into(), 7));
}

#[test]
fn adopts_legacy_version_one_and_creates_the_missing_browser_tables() {
    let connection = Connection::open_in_memory().unwrap();
    connection.execute_batch(PROFILE_SQL).unwrap();
    connection
        .execute_batch(
            "DROP TABLE site_icons;
             DROP TABLE imported_profile;
             ALTER TABLE logins ADD COLUMN created_ms INTEGER NOT NULL;
             PRAGMA user_version = 1;
             INSERT INTO history (url, last_visit_ms) VALUES ('https://example.com/', 1);",
        )
        .unwrap();
    migrate(&connection).unwrap();

    let rows: (i64, i64) = connection
        .query_row(
            "SELECT (SELECT count(*) FROM history), (SELECT count(*) FROM imported_profile)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(rows, (1, 0));
    assert!(registry::migrate(&connection).is_err());
}

#[test]
fn adopts_the_registry_without_losing_the_active_profile_or_sync_marks() {
    let connection = Connection::open_in_memory().unwrap();
    connection.execute_batch(REGISTRY_SQL).unwrap();
    connection
        .execute_batch(
            "PRAGMA user_version = 2;
             INSERT INTO settings VALUES ('active_profile', 'default');
             INSERT INTO sync_marks VALUES ('default', 'Profile 1', 'history', 5000);",
        )
        .unwrap();
    registry::migrate(&connection).unwrap();
    let (version, active, mark): (i64, String, i64) = connection
        .query_row(
            "SELECT (SELECT user_version FROM pragma_user_version),
                    (SELECT value FROM settings), (SELECT mark FROM sync_marks)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!((version, active.as_str(), mark), (1, "default", 5000));
    assert!(migrate(&connection).is_err());
}

#[test]
#[ignore = "developer command for exporting disposable baseline source databases"]
fn create_browser_baseline_sources() {
    let dir = std::env::var_os("EXEC_BROWSER_BASELINE_SOURCE_DIR").expect("output directory");
    let dir = std::path::PathBuf::from(dir);
    let profile = dir.join("browser.sqlite");
    let registry = dir.join("profiles.sqlite");
    assert!(
        !profile.exists() && !registry.exists(),
        "fresh paths required"
    );
    BrowserStore::open(&profile).unwrap();
    BrowserStore::open_with(&registry, registry::migrate).unwrap();
}

#[test]
fn a_migration_failure_leaves_the_existing_browser_file_in_place() {
    let dir = std::env::temp_dir().join(format!("exec-browser-store-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("browser.sqlite");
    let connection = Connection::open(&path).unwrap();
    connection
        .execute_batch("CREATE TABLE marker (id INTEGER);")
        .unwrap();
    drop(connection);

    let result = BrowserStore::open_with(&path, |connection| {
        connection.execute_batch("ALTER TABLE missing_table DROP COLUMN unused;")
    });
    let reopened = Connection::open(&path).unwrap();
    let marker: bool = reopened
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'marker')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(result.is_err());
    assert!(marker, "the original file must remain at its path");
    drop(reopened);
    std::fs::remove_dir_all(dir).unwrap();
}
