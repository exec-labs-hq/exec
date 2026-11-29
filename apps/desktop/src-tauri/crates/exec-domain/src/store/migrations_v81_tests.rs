//! V81 removes organizations from local storage without losing a person's rows.
use super::v66_tests::connection_through;
use super::*;

const NOTICE: &str = "INSERT INTO notifications(id,user_id,organization_id,shape,source,kind,severity,\
    dedupe_key,subject_kind,subject_id,params,item_count,version,occurred_at_ms,observed_at_ms) \
    VALUES(?1,'u',?2,'alert','loops','loops.run.failed','action','same-key','run','r','{}',1,1,1,1)";

fn columns(connection: &Connection, table: &str) -> Vec<String> {
    connection
        .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

// Wrong outcome: a column that still stamps an organization keeps the old model alive in storage.
#[test]
fn v81_drops_the_organization_column_from_every_owner_table() {
    let connection = connection_through(80);
    let tables = [
        "mcp_clients",
        "runs",
        "loops",
        "notifications",
        "usage_events",
    ];
    for table in tables {
        assert!(columns(&connection, table).contains(&"organization_id".to_string()));
    }
    assert_eq!(run_through(&connection, 81).unwrap(), [81]);
    for table in tables {
        assert!(
            !columns(&connection, table).contains(&"organization_id".to_string()),
            "{table}"
        );
    }
}

// Wrong outcome: the same notice once per organization would show twice, or the unique index would refuse to build.
#[test]
fn v81_collapses_per_organization_duplicates_into_one_notice_and_keeps_usage() {
    let connection = connection_through(80);
    connection
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
             INSERT INTO usage_events(id,request_id,user_id,organization_id,capability,path,provider,status,total_cost_usd,created_at,updated_at)
               VALUES('e','request-1','u','org-a','realtime','direct','openai','ok','0.25',1,1);",
        )
        .unwrap();
    connection.execute(NOTICE, ["n1", ""]).unwrap();
    connection.execute(NOTICE, ["n2", "org-a"]).unwrap();
    connection.execute(NOTICE, ["n3", "org-b"]).unwrap();

    assert_eq!(run_through(&connection, 81).unwrap(), [81]);

    let kept: Vec<String> = connection
        .prepare("SELECT id FROM notifications")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(kept, ["n3"], "the newest copy survives");
    let cost: String = connection
        .query_row(
            "SELECT total_cost_usd FROM usage_events WHERE request_id='request-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(cost, "0.25");
}

// A later insert or heartbeat must not replace a more recently changed statement.
#[test]
fn v81_dedupe_keeps_the_newest_meaningful_update_with_a_stable_tie_break() {
    for (update, expected) in [
        ("occurred_at_ms = 100", "n1"),
        ("resolved_at_ms = 100", "n1"),
        ("read_at_ms = 100", "n1"),
        ("dismissed_at_ms = 100", "n1"),
        ("observed_at_ms = 100", "n3"),
        ("delivered_at_ms = 100", "n3"),
        ("version = 2, resolved_at_ms = NULL", "n1"),
    ] {
        let connection = connection_through(80);
        connection.execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);",
        ).unwrap();
        connection.execute(NOTICE, ["n1", "org-a"]).unwrap();
        connection.execute(NOTICE, ["n3", "org-b"]).unwrap();
        connection.execute(NOTICE, ["n2", "org-c"]).unwrap();
        connection
            .execute_batch(&format!(
                "UPDATE notifications SET {update} WHERE id = 'n1'"
            ))
            .unwrap();

        assert_eq!(run_through(&connection, 81).unwrap(), [81]);
        let kept: String = connection
            .query_row("SELECT id FROM notifications", [], |row| row.get(0))
            .unwrap();
        assert_eq!(kept, expected, "update: {update}");
    }
}
