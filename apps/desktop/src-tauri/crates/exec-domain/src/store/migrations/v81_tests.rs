//! V81 additive Loop/Run sandbox isolation columns and custom Loop MCP grants.

use super::*;

#[test]
fn v81_adds_loop_and_run_isolation_columns_without_altering_existing_rows() {
    let db = Connection::open_in_memory().unwrap();
    db.pragma_update(None, "foreign_keys", "ON").unwrap();
    run_through(&db, 80).unwrap();
    db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
           VALUES('loop-1','u','','repo','nightly','Nightly','Keep CI green',1,1);
         INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                          phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
           VALUES('run-1','loop-1',1,'u','','repo',1,'manual','running','Keep CI green',60,1,1,1,'run-1');",
    )
    .unwrap();

    assert_eq!(run_through(&db, 81).unwrap(), [81]);

    let loop_iso: (String, Option<String>) = db
        .query_row(
            "SELECT isolation_mode, sandbox_profile FROM loops WHERE id='loop-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(loop_iso, ("project_worktree".into(), None));

    type RunSandboxRow = (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let run_iso: RunSandboxRow = db
        .query_row(
            "SELECT isolation_mode, sandbox_profile, sandbox_image_digest, sandbox_container_id,
                    sandbox_export_state, sandbox_patch_path
             FROM runs WHERE id='run-1'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(
        run_iso,
        ("project_worktree".into(), None, None, None, None, None)
    );

    assert!(db
        .execute(
            "UPDATE loops SET isolation_mode='bogus' WHERE id='loop-1'",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "UPDATE runs SET isolation_mode='bogus' WHERE id='run-1'",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "UPDATE runs SET sandbox_export_state='bogus' WHERE id='run-1'",
            []
        )
        .is_err());
    for state in ["pending", "exported", "failed", "not_applicable"] {
        db.execute(
            "UPDATE runs SET sandbox_export_state=?1 WHERE id='run-1'",
            [state],
        )
        .unwrap();
    }

    db.execute(
        "INSERT INTO loop_mcp_grants(
           id,user_id,loop_id,server_id,transport,endpoint_or_command,created_at_ms,updated_at_ms
         ) VALUES('g1','u','loop-1','linear','http','https://mcp.linear.app',1,1)",
        [],
    )
    .unwrap();
    assert!(db
        .execute(
            "INSERT INTO loop_mcp_grants(
               id,user_id,loop_id,server_id,transport,endpoint_or_command,created_at_ms,updated_at_ms
             ) VALUES('g2','u','loop-1','linear','stdio','npx',1,1)",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "INSERT INTO loop_mcp_grants(
               id,user_id,loop_id,server_id,transport,endpoint_or_command,created_at_ms,updated_at_ms
             ) VALUES('g3','u','loop-1','other','sse','https://example.test',1,1)",
            []
        )
        .is_err());

    let fk_errors: i64 = db
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(fk_errors, 0);
}
