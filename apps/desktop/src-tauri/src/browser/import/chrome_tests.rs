use super::*;

/// Build a minimal Chrome-shaped cookie database at `path`.
fn seed_cookie_db(path: &Path, rows: &[(&str, &str, &[u8])]) {
    let connection = Connection::open(path).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE meta (key TEXT, value TEXT);
             INSERT INTO meta VALUES ('version', '24');
             CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB, path TEXT,
               is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, expires_utc INTEGER,
               has_expires INTEGER, top_frame_site_key TEXT);",
        )
        .unwrap();
    for (host, name, value) in rows {
        connection
            .execute(
                "INSERT INTO cookies VALUES (?1, ?2, ?3, '/', 1, 1, 1, 13400000000000000, 1, '')",
                rusqlite::params![host, name, value],
            )
            .unwrap();
    }
}

#[test]
fn reads_only_cookies_changed_after_the_mark() {
    let dir = std::env::temp_dir().join(format!("exec-chrome-delta-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("Cookies");
    seed_cookie_db(
        &path,
        &[("a.com", "old", b"v10a"), ("a.com", "new", b"v10b")],
    );
    let connection = Connection::open(&path).unwrap();
    connection
        .execute_batch(
            "ALTER TABLE cookies ADD COLUMN last_update_utc INTEGER NOT NULL DEFAULT 0;
             UPDATE cookies SET last_update_utc = CASE name WHEN 'old' THEN 100 ELSE 300 END;",
        )
        .unwrap();
    drop(connection);

    let all = read_cookies(&dir, None).unwrap();
    let changed = read_cookies(&dir, Some(200)).unwrap();
    let none = read_cookies(&dir, Some(300)).unwrap();

    assert_eq!((all.rows.len(), all.newest), (2, Some(300)));
    assert_eq!(
        changed
            .rows
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        ["new"]
    );
    assert_eq!(changed.newest, Some(300));
    assert_eq!((none.rows.len(), none.newest), (0, None));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn discovers_profiles_with_a_cookie_database() {
    let root = std::env::temp_dir().join(format!("exec-chrome-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let default_dir = root.join("Default");
    fs::create_dir_all(&default_dir).unwrap();
    seed_cookie_db(&default_dir.join("Cookies"), &[("a.com", "x", b"v10zz")]);
    // A sibling folder without a Cookies file must be ignored.
    fs::create_dir_all(root.join("Crashpad")).unwrap();

    let profiles = discover_profiles(&root);
    assert_eq!(profiles.len(), 1);
    assert_eq!(profiles[0].id, "Default");
    assert_eq!(profiles[0].name, "Default profile");
    assert_eq!(profiles[0].cookie_count, 1);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn reads_encrypted_cookie_rows() {
    let dir = std::env::temp_dir().join(format!("exec-chrome-read-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    seed_cookie_db(
        &dir.join("Cookies"),
        &[
            ("example.com", "session", b"v10ciphertext"),
            ("example.com", "theme", b"v10dark"),
        ],
    );

    let cookies = read_cookies(&dir, Some(i64::MAX)).unwrap();
    assert!(cookies.hashed_values);
    // This Chrome records no change times: always everything, no mark.
    assert_eq!(cookies.newest, None);
    assert_eq!(cookies.rows.len(), 2);
    assert!(cookies
        .rows
        .iter()
        .any(|cookie| cookie.name == "session" && cookie.host == "example.com"));
    assert!(cookies.rows.iter().all(|cookie| cookie.secure
        && cookie.http_only
        && cookie.same_site == 1
        && cookie.has_expires
        && !cookie.partitioned));

    let _ = fs::remove_dir_all(&dir);
}
