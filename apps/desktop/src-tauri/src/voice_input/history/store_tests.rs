use super::*;

fn memory() -> Connection {
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&mut db).unwrap();
    db
}

fn entry(id: &str, kind: Kind, text: &str, at: i64, app: &str) -> Entry {
    Entry::new(id.into(), kind, text, at, Some(app)).unwrap()
}

#[test]
fn rows_survive_reopen_without_crossing_account_boundaries() {
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("voice-history");
    let mut db = open(&root).unwrap();
    let first = || entry("same", Kind::Dictation, "first account", 1, "Mail");
    assert!(insert(&mut db, "alice", first()).unwrap());
    assert!(!insert(&mut db, "alice", first()).unwrap());
    assert!(insert(
        &mut db,
        "bob",
        entry("same", Kind::Voice, "second account", 1, "Exec"),
    )
    .unwrap());
    drop(db);

    let db = open(&root).unwrap();
    assert!(!delete(&db, "charlie", "same").unwrap());
    let alice = list(&db, "alice", Query::default()).unwrap();
    assert_eq!(alice.entries.len(), 1);
    assert_eq!(alice.entries[0].text, "first account");
    assert_eq!(alice.apps.as_deref().unwrap(), ["Mail"]);
    assert!(delete(&db, "alice", "same").unwrap());
    assert!(list(&db, "alice", Query::default())
        .unwrap()
        .entries
        .is_empty());
    let bob = list(&db, "bob", Query::default()).unwrap();
    assert_eq!(bob.entries[0].text, "second account");
    assert_eq!(bob.apps.as_deref().unwrap(), ["Exec"]);
    assert!(!delete(&db, "alice", "same").unwrap());
}

#[test]
fn a_cursor_handles_tied_times_and_literal_unicode_filtering() {
    let mut db = memory();
    for number in 0..(PAGE_SIZE + 7) {
        assert!(insert(
            &mut db,
            "alice",
            entry(
                &format!("{number:03}"),
                Kind::Dictation,
                "E\u{301}tat 100%_ok",
                42,
                "Mail"
            ),
        )
        .unwrap());
    }
    for (id, kind, text, time, app) in [
        ("wrong-type", Kind::Voice, "État 100%_ok", 43, "Mail"),
        ("wrong-date", Kind::Dictation, "État 100%_ok", 12, "Mail"),
        ("wrong-text", Kind::Dictation, "État 100xyzok", 43, "Mail"),
        ("wrong-app", Kind::Dictation, "État 100%_ok", 43, "Exec"),
    ] {
        insert(&mut db, "alice", entry(id, kind, text, time, app)).unwrap();
    }
    let query = |cursor| Query {
        search: Some(" état 100%_ ".into()),
        kind: Some(Kind::Dictation),
        since: Some(41),
        cursor,
        app_name: Some("Mail".into()),
    };
    let page = list(&db, "alice", query(None)).unwrap();
    assert_eq!(page.entries.len(), PAGE_SIZE);
    assert_eq!(page.entries.last().unwrap().id, "007");
    let end = list(&db, "alice", query(page.next_cursor)).unwrap();
    assert_eq!(end.entries.len(), 7);
    assert_eq!(end.entries.first().unwrap().id, "006");
    assert_eq!(end.entries.last().unwrap().id, "000");
    assert!(end.next_cursor.is_none());
}

#[test]
fn history_capacity_is_independent_per_account() {
    let mut db = memory();
    insert(
        &mut db,
        "other-account",
        entry("first", Kind::Voice, "other text", 0, "Exec"),
    )
    .unwrap();
    for at in 0..=ROW_LIMIT {
        insert(
            &mut db,
            "active",
            entry(&at.to_string(), Kind::Voice, "text", at, "Exec"),
        )
        .unwrap();
    }
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM takes WHERE owner = 'active'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, ROW_LIMIT);
    assert!(!delete(&db, "active", "0").unwrap());
    assert_eq!(
        list(&db, "other-account", Query::default())
            .unwrap()
            .entries
            .len(),
        1
    );
}

#[test]
fn entries_clip_safely_and_queries_validate_bounds() {
    let long = "a".repeat(MAX_TEXT_BYTES - 1) + "😺";
    assert_eq!(
        entry("a", Kind::Voice, &long, 1, "").text.len(),
        MAX_TEXT_BYTES - 1
    );
    assert!(Entry::new("a".into(), Kind::Voice, " \t", 1, None).is_none());
    assert!(!Query {
        search: Some("😺".repeat(MAX_SEARCH_CHARS + 1)),
        ..Query::default()
    }
    .valid());
    assert!(Query {
        search: Some("😺".repeat(MAX_SEARCH_CHARS)),
        ..Query::default()
    }
    .valid());
    assert!(!valid_id("a\0b"));
}

#[test]
fn disabling_and_clearing_are_persistent_and_account_scoped() {
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("voice-history");
    let mut db = open(&root).unwrap();
    for owner in ["alice", "bob"] {
        assert!(insert(
            &mut db,
            owner,
            entry("first", Kind::Voice, "old text", 1, "Exec")
        )
        .unwrap());
    }
    assert!(set_enabled(&db, "alice", false).unwrap());
    assert!(!status(&db, "alice").unwrap().enabled);
    assert!(status(&db, "alice").unwrap().has_entries);
    assert!(!insert(
        &mut db,
        "alice",
        entry("second", Kind::Voice, "new text", 2, "Exec")
    )
    .unwrap());
    assert!(status(&db, "bob").unwrap().enabled);
    drop(db);

    let mut db = open(&root).unwrap();
    clear(&db, "alice").unwrap();
    let alice = status(&db, "alice").unwrap();
    assert!(!alice.enabled);
    assert!(!alice.has_entries);
    assert!(status(&db, "bob").unwrap().has_entries);
    purge(&mut db, "alice").unwrap();
    assert!(status(&db, "alice").unwrap().enabled);
    assert!(!status(&db, "alice").unwrap().has_entries);
    assert!(status(&db, "bob").unwrap().has_entries);
}

#[test]
fn a_read_snapshot_does_not_hold_writes_at_capacity() {
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("voice-history");
    let mut writer = open(&root).unwrap();
    let padded = "x".repeat(MAX_TEXT_BYTES - 8);
    let target = format!("needle {padded}");
    let fill = writer.transaction().unwrap();
    for at in 1..=ROW_LIMIT {
        let text = if at == 1 { &target } else { &padded };
        fill.execute(
            "INSERT INTO takes(owner, id, kind, text, created_at) VALUES('alice', ?1, 'voice', ?2, ?3)",
            params![at.to_string(), text, at],
        ).unwrap();
    }
    fill.commit().unwrap();

    let reader = open_reader(&root).unwrap();
    let snapshot = reader.unchecked_transaction().unwrap();
    assert!(status(&snapshot, "alice").unwrap().has_entries);
    // A scan on an old snapshot must allow the next record to commit without SQLite waiting.
    writer.busy_timeout(Duration::ZERO).unwrap();
    assert!(insert(
        &mut writer,
        "alice",
        entry("new", Kind::Voice, "new text", ROW_LIMIT + 1, "Exec")
    )
    .unwrap());
    let query = || Query {
        search: Some("needle".into()),
        ..Query::default()
    };
    assert_eq!(
        super::query::list_snapshot(&snapshot, "alice", query())
            .unwrap()
            .entries
            .len(),
        1
    );
    drop(snapshot);
    assert!(list(&reader, "alice", query()).unwrap().entries.is_empty());
}

#[test]
fn upgrade_preserves_existing_transcripts() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("schema.sql")).unwrap();
    db.execute_batch(
        "CREATE INDEX takes_device_date ON takes(created_at DESC, id DESC, owner DESC);
         INSERT INTO takes VALUES ('owner', 'old', 'voice', 'before upgrade', 1, 'Exec');",
    )
    .unwrap();
    db.pragma_update(None, "user_version", 1_i64).unwrap();
    db.pragma_update(None, "application_id", APPLICATION_ID)
        .unwrap();
    initialize(&mut db).unwrap();
    assert!(status(&db, "owner").unwrap().enabled);
    assert_eq!(
        list(&db, "owner", Query::default()).unwrap().entries[0].text,
        "before upgrade"
    );
}
